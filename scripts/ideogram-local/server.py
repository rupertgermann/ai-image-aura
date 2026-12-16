"""Loopback OpenAI image endpoints for the pinned Ideogram runtimes."""

import argparse
import base64
import io
import json
import math
import os
import re
import secrets
import sys
import time
from contextlib import ExitStack
from email import policy
from email.parser import BytesParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock, Thread

from cache import IMAGE_GUARD, MODEL_ID, NATIVE, RUNTIMES, TEXT_GUARD
from runtime import DEFAULT_SAMPLING, ImageAdapter, NativeClient, Runtime, RuntimeUnavailable, png_bytes
from screening import Screening, ScreeningRejected, ScreeningUnavailable

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["HF_HUB_DISABLE_IMPLICIT_TOKEN"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"

MAX_BODY = 128 * 1024 * 1024
MAX_SEED = 2 ** 53 - 1
IMAGE_FORMATS = ("PNG", "JPEG", "WEBP")
SETTINGS = {
    "promptMode", "captionValidation", "effectiveCaption", "snapback", "negativePrompt", "adapter",
    "runtime", "runtimeRevision", "weightRevision", *DEFAULT_SAMPLING,
}


class HTTPError(ValueError):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def json_object(raw: bytes | str, label: str) -> dict:
    def object_pairs(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError(f"{label} contains duplicate keys.")
        return result

    def invalid_constant(value):
        raise ValueError(f"{label} has an invalid number: {value}.")

    result = json.loads(raw, object_pairs_hook=object_pairs, parse_constant=invalid_constant)
    if not isinstance(result, dict):
        raise ValueError(f"{label} must be a JSON object.")
    return result


def numeric(value, label: str) -> int | float:
    if type(value) not in (int, float) or not math.isfinite(value):
        raise ValueError(f"{label} must be a finite number.")
    return value


def text_value(value, label: str, *, empty: bool = False) -> str:
    if not isinstance(value, str) or (not empty and not value.strip()):
        raise ValueError(f"{label} must be a non-empty string.")
    if len(value.encode("utf-8")) > 64 * 1024 or "\x00" in value:
        raise ValueError(f"{label} is too long or contains an invalid character.")
    return value


def read_size(value) -> tuple[int, int]:
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{1,5}x[0-9]{1,5}", value):
        raise ValueError("Provide both output dimensions in the form 1024x1024.")
    width, height = (int(side) for side in value.split("x"))
    return width, height


def validate_size(size: tuple[int, int], *, grid: bool) -> None:
    width, height = size
    if not (256 <= min(size) and max(size) <= 8192
            and width * height <= 4096 ** 2 and max(size) <= 6 * min(size)):
        raise ValueError(f"Output size {width}x{height} is outside the Ideogram limits. "
                         "Use 256–8192 pixels per side, at most 4096² pixels total, and at most a 6:1 aspect ratio.")
    if grid and (width % 16 or height % 16):
        raise ValueError("Explicit width and height must each be a multiple of 16.")


def choose_adapter(settings: dict, adapters: list[ImageAdapter]) -> tuple[ImageAdapter | None, float]:
    if "adapter" not in settings:
        return None, 1.0
    choice = settings["adapter"]
    if not isinstance(choice, dict) or set(choice) - {"id", "strength", "revision"}:
        raise ValueError("Choose an installed image LoRA and specify its strength.")
    adapter = next((item for item in adapters if item.id == choice.get("id")), None)
    if adapter is None:
        raise ValueError("The chosen image LoRA is unavailable on this runtime. Install it or remove the selection.")
    if "revision" in choice and choice["revision"] != adapter.revision:
        raise ValueError("The chosen image LoRA has changed since this request was saved.")
    return adapter, numeric(choice.get("strength", 1.0), "LoRA strength")


def caption_warnings(runtime: Runtime, caption: str, *, editing: bool, validation: str) -> list[str]:
    structured = json_object(caption, "Caption")
    if ("instruction_caption" in structured) != editing:
        raise ValueError("Edits require an instruction_caption. Generation requires a generation caption.")
    issues = runtime.caption_verifier.verify_raw(caption)
    if issues and validation == "strict":
        raise ValueError("Caption validation failed. " + " ".join(issues))
    return issues


def multipart(raw: bytes, content_type: str) -> tuple[dict, list[bytes]]:
    message = BytesParser(policy=policy.default).parsebytes(
        b"Content-Type: " + content_type.encode("ascii") + b"\r\n\r\n" + raw,
    )
    if not message.is_multipart() or message.defects:
        raise ValueError("Invalid multipart request.")
    fields, files = {}, []
    for part in message.iter_parts():
        name = part.get_param("name", header="content-disposition")
        if part.get_content_disposition() != "form-data" or not name or part.is_multipart():
            raise ValueError("Invalid multipart form field.")
        payload = part.get_payload(decode=True)
        if name == "mask":
            raise ValueError("The Ideogram runtime does not support painted masks.")
        if name in ("image", "image[]") and part.get_filename():
            if len(files) == 320:
                raise ValueError("Too many reference images for the Ideogram token budget.")
            files.append(payload)
        elif part.get_filename() or name in fields:
            raise ValueError("Invalid or repeated edit field.")
        else:
            fields[name] = payload.decode("utf-8")
    if "aura_settings" in fields:
        fields["aura_settings"] = json_object(fields["aura_settings"], "aura_settings")
    for field in ("seed", "n"):
        if field in fields:
            if not re.fullmatch(r"[0-9]{1,16}", fields[field]):
                raise ValueError(f"{field} must be a non-negative integer.")
            fields[field] = int(fields[field])
    return fields, files


class Adapter:
    def __init__(self, runtime: Runtime, screening: Screening):
        self.runtime = runtime
        self.screening = screening
        self.inference_lock = Lock()
        self.startup_error = "The Ideogram runtime and offline screening are loading. Try again shortly."

    def initialize(self, *, check_only: bool = False) -> None:
        try:
            if reason := self.screening.missing():
                raise ScreeningUnavailable(reason)
            self.runtime.initialize()
            if not check_only:
                self.screening.load()
        except (RuntimeUnavailable, ScreeningUnavailable) as error:
            self.startup_error = str(error)
        else:
            self.startup_error = None

    def unavailable(self) -> str | None:
        if self.startup_error:
            return self.startup_error
        if self.runtime.native:
            try:
                self.runtime.native.check()
            except RuntimeUnavailable as error:
                return str(error)
        return None

    def capabilities(self) -> dict:
        reason = self.unavailable()
        runtime = self.runtime
        return {"models": [{
            "id": MODEL_ID, "runtime": runtime.name, "ready": reason is None,
            **({"reason": reason} if reason else {}),
            **({"device": runtime.device} if runtime.device else {}),
            "runtimeRevision": runtime.runtime_revision, "weightRevision": runtime.weight_revision,
            "features": runtime.features(),
            "adapters": [adapter.report() for adapter in runtime.adapters()],
            "screening": {"textRevision": TEXT_GUARD.revision, "imageRevision": IMAGE_GUARD.revision},
        }]}

    def generate(self, fields: dict, files: list[bytes], *, editing: bool) -> list:
        from PIL import Image

        if fields.get("model", MODEL_ID) != MODEL_ID:
            raise HTTPError(404, "This route serves ideogram-4.6-dev.")
        if "mask" in fields:
            raise ValueError("The Ideogram runtime does not support painted masks.")
        if editing and not files:
            raise ValueError("Attach at least one reference image for an edit.")

        with ExitStack() as stack:
            references = []
            for index, content in enumerate(files, 1):
                try:
                    image = stack.enter_context(Image.open(io.BytesIO(content), formats=IMAGE_FORMATS))
                    if getattr(image, "is_animated", False):
                        raise ValueError("Animated references are unsupported.")
                except (OSError, Image.DecompressionBombError) as error:
                    raise ValueError(f"Reference image {index} must be a supported PNG, JPEG or WebP.") from error
                references.append(image)
            return self.run(fields, references)

    def run(self, fields: dict, references: list) -> list:
        runtime = self.runtime
        with self.inference_lock:
            if reason := self.unavailable():
                raise RuntimeUnavailable(reason)

            prompt = text_value(fields.get("prompt"), "Prompt")
            settings = fields.get("aura_settings", {})
            if not isinstance(settings, dict) or set(settings) - SETTINGS:
                raise ValueError("Invalid Ideogram aura_settings.")
            for key, current in (("runtime", runtime.name), ("runtimeRevision", runtime.runtime_revision),
                                 ("weightRevision", runtime.weight_revision)):
                if key in settings and settings[key] != current:
                    raise ValueError(f"The saved Ideogram {key} differs from the active route. Select the saved runtime and weights.")

            size = read_size(fields["size"]) if "size" in fields else (None if references else (1024, 1024))
            target = size if size else references[0].size
            validate_size(target, grid=size is not None)
            if runtime.name == NATIVE and (target[0] % 16 or target[1] % 16):
                raise ValueError("The native Ideogram route needs an explicit size in multiples of 16 for this edit.")
            runtime.check_sizes([references] if references else None,
                                width=size[0] if size else None, height=size[1] if size else None)

            features = runtime.features()
            mode = settings.get("promptMode", "magic" if features["magicPrompt"] else "plain")
            validation = settings.get("captionValidation", "strict")
            if mode not in ("plain", "magic", "json") or validation not in ("strict", "warn"):
                raise ValueError("Unknown Ideogram prompt mode or caption validation mode.")
            effective = text_value(settings["effectiveCaption"], "Saved caption") if "effectiveCaption" in settings else None
            if effective is None and mode == "magic" and not features["magicPrompt"]:
                raise ValueError("Local Magic Prompt is unavailable on this route. Install its weights or choose plain text or JSON.")
            if "snapback" in settings and type(settings["snapback"]) is not bool:
                raise ValueError("Snapback must be true or false.")
            if settings.get("snapback") is True and not features["snapback"]:
                raise ValueError("Snapback needs the BF16 or official NF4 runtime.")
            snapback = bool(references and references[0].size == target and features["snapback"]
                            and settings.get("snapback", True))

            count = fields.get("n", 1)
            seed = fields.get("seed", secrets.randbelow(2 ** 32))
            if type(count) is not int or not 1 <= count <= 4:
                raise ValueError("Choose between one and four result slots.")
            if type(seed) is not int or not 0 <= seed <= MAX_SEED:
                raise ValueError("Seed must be an integer between 0 and 9007199254740991.")

            adapter, strength = choose_adapter(settings, runtime.adapters() if "adapter" in settings else [])
            sampling = {key: numeric(settings.get(key, default), key) for key, default in DEFAULT_SAMPLING.items()}
            if type(sampling["steps"]) is not int or not 1 <= sampling["steps"] <= 100 or sampling["std"] <= 0:
                raise ValueError("Use 1–100 sampling steps and a standard deviation greater than zero.")
            if not features["advancedSampling"] and any(
                sampling[key] != default for key, default in DEFAULT_SAMPLING.items() if key != "steps"
            ):
                raise ValueError("Advanced sampling needs the BF16 or official NF4 runtime.")
            if settings.get("guidanceScale", 1) != 1 or "negativePrompt" in settings:
                if not adapter or not adapter.caption_dropout:
                    raise ValueError("Classifier-free guidance and negative prompts require an image LoRA trained with caption dropout.")
                if sampling["guidanceScale"] < 1:
                    raise ValueError("Guidance scale must be at least one.")
            if "negativePrompt" in settings:
                negative = text_value(settings["negativePrompt"], "Negative prompt", empty=True)
                if negative:
                    if sampling["guidanceScale"] <= 1:
                        raise ValueError("Increase guidance scale above one to use a negative prompt.")
                    runtime.validate_text(negative, False, "Negative prompt")
                    sampling["negativePrompt"] = negative

            warnings = []
            if effective is None and mode != "magic":
                effective = prompt
            if effective is not None and mode in ("magic", "json"):
                warnings.extend(caption_warnings(runtime, effective, editing=bool(references), validation=validation))
            if settings.get("snapback") is True and not snapback:
                warnings.append("Snapback applies only when the output retains the dimensions of reference image 1.")
            runtime.validate_text(prompt, bool(references), "Prompt")
            self.screening.text(prompt, "Prompt")
            if "negativePrompt" in sampling:
                self.screening.text(sampling["negativePrompt"], "Negative prompt")
            prepared = []
            for index, image in enumerate(references, 1):
                try:
                    image = image.convert("RGB")
                except OSError as error:
                    raise ValueError(f"Reference image {index} is unreadable.") from error
                self.screening.image(image, f"Reference image {index}")
                prepared.append(image)

            if effective is None:
                effective = text_value(runtime.expand(prompt, prepared, target, seed), "Effective caption")
                warnings.extend(caption_warnings(runtime, effective, editing=bool(references), validation=validation))
            if effective != prompt:
                runtime.validate_text(effective, bool(references), "Effective caption")
                self.screening.text(effective, "Effective caption")

            sampler = ("V4_6_TURBO_12" if all(sampling[key] == DEFAULT_SAMPLING[key]
                                        for key in DEFAULT_SAMPLING) else "logit_normal_euler")
            results = []
            for slot in range(count):
                current_seed = (seed + slot) % (MAX_SEED + 1)
                metadata = {
                    "effectiveCaption": effective, "seed": current_seed, "width": target[0], "height": target[1],
                    "runtime": runtime.name, "runtimeRevision": runtime.runtime_revision,
                    "weightRevision": runtime.weight_revision, "sampler": sampler, "snapback": snapback,
                    **sampling,
                }
                if warnings:
                    metadata["warnings"] = warnings
                if adapter:
                    metadata["adapter"] = {"id": adapter.id, "revision": adapter.revision, "strength": strength}
                try:
                    image = runtime.render(effective, prepared, target, size, current_seed, sampling, snapback,
                                           adapter, strength)
                    if image.size != target:
                        raise RuntimeError("The runtime returned unexpected output dimensions.")
                    self.screening.image(image, f"Output image {slot + 1}")
                    results.append({"b64_json": base64.b64encode(png_bytes(image)).decode(),
                                    "aura_metadata": metadata})
                except ScreeningRejected as error:
                    results.append({"error": {"message": str(error)}, "aura_metadata": metadata})
                except ScreeningUnavailable as error:
                    if not results:
                        raise
                    for remaining in range(slot, count):
                        results.append({
                            "error": {"message": str(error)},
                            "aura_metadata": {"seed": (seed + remaining) % (MAX_SEED + 1)},
                        })
                    break
                except RuntimeUnavailable as error:
                    results.append({"error": {"message": str(error)}, "aura_metadata": metadata})
                except Exception as error:
                    print(f"Ideogram slot {slot + 1} failed ({type(error).__name__})", file=sys.stderr, flush=True)
                    results.append({
                        "error": {"message": f"Ideogram output {slot + 1} failed ({type(error).__name__}). "
                                             "Check the selected runtime, device memory and image LoRA."},
                        "aura_metadata": metadata,
                    })
            return results


def create_server(app: Adapter, port: int, origins: set[str]) -> ThreadingHTTPServer:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def respond(self, status: int, payload: dict | None = None):
            self.send_response(status)
            origin = self.headers.get("Origin")
            if origin in origins:
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
                self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Cache-Control", "no-store")
            body = json.dumps(payload, ensure_ascii=False).encode() if payload is not None else b""
            if body:
                self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if body:
                try:
                    self.wfile.write(body)
                except (BrokenPipeError, ConnectionResetError):
                    pass

        def authorized(self):
            origin = self.headers.get("Origin")
            host = self.headers.get("Host", "").split(":")[0]
            if ((origin and origin not in origins) or host not in ("127.0.0.1", "localhost")):
                self.respond(403, {"error": {"message": "Origin or host is not allowed on the Ideogram loopback route."}})
                return False
            return True

        def do_OPTIONS(self):
            if self.authorized():
                self.respond(204)

        def do_GET(self):
            if not self.authorized():
                return
            if self.path == "/health":
                self.respond(200, {"status": "ok"})
            elif self.path == "/v1/models":
                self.respond(200, {"object": "list", "data": [{
                    "id": MODEL_ID, "object": "model", "owned_by": "local", "routing": "direct",
                }]})
            elif self.path == "/aura/v1/capabilities":
                self.respond(200, app.capabilities())
            else:
                self.respond(404, {"error": {"message": "Unknown Ideogram endpoint."}})

        def do_POST(self):
            if not self.authorized():
                return
            editing = self.path == "/v1/images/edits"
            if not editing and self.path != "/v1/images/generations":
                self.respond(404, {"error": {"message": "Unknown Ideogram endpoint."}})
                return
            try:
                length = int(self.headers.get("Content-Length", 0))
                if not 0 < length <= MAX_BODY:
                    raise HTTPError(413, "The image request is empty or exceeds 128 MiB.")
                content_type = self.headers.get_content_type()
                if editing and content_type == "multipart/form-data":
                    fields, files = multipart(self.rfile.read(length), self.headers["Content-Type"])
                elif not editing and content_type == "application/json":
                    fields, files = json_object(self.rfile.read(length), "Request"), []
                else:
                    raise HTTPError(415, "Use JSON for generations and multipart/form-data for edits.")
                results = app.generate(fields, files, editing=editing)
                self.respond(200, {"created": int(time.time()), "data": results})
            except HTTPError as error:
                self.respond(error.status, {"error": {"message": str(error)}})
            except ScreeningRejected as error:
                self.respond(422, {"error": {"message": str(error)}})
            except (ScreeningUnavailable, RuntimeUnavailable) as error:
                self.respond(503, {"error": {"message": str(error)}})
            except (ValueError, RecursionError, OverflowError) as error:
                self.respond(400, {"error": {"message": str(error)}})
            except Exception as error:
                print(f"Ideogram request failed ({type(error).__name__})", file=sys.stderr, flush=True)
                self.respond(500, {"error": {"message": f"Ideogram request failed ({type(error).__name__}). "
                                                       "Check the selected runtime and device memory."}})

    return ThreadingHTTPServer(("127.0.0.1", port), Handler)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime", required=True, choices=RUNTIMES)
    parser.add_argument("--cache-dir", required=True, type=Path)
    parser.add_argument("--port", type=int, default=1235)
    parser.add_argument("--origins", default="")
    parser.add_argument("--device", choices=("auto", "mps", "cuda", "cpu"), default="auto")
    parser.add_argument("--native-url")
    parser.add_argument("--native-key-file", type=Path)
    parser.add_argument("--native-revision", default="")
    parser.add_argument("--native-weights-id", default="")
    parser.add_argument("--check", action="store_true", help="Check offline cache and imports, then exit.")
    args = parser.parse_args()
    native = None
    if args.runtime == NATIVE and not args.check:
        if not (args.native_url and args.native_key_file and args.native_revision and args.native_weights_id):
            parser.error("Native serving requires --native-url, --native-key-file, --native-revision and --native-weights-id.")
        try:
            native = NativeClient(args.native_url, args.native_key_file.read_text().strip())
        except (OSError, ValueError) as error:
            parser.error(str(error))

    cache = args.cache_dir.resolve()
    runtime = Runtime(args.runtime, cache, device=args.device, native=native,
                      native_revision=args.native_revision, native_weights=args.native_weights_id)
    app = Adapter(runtime, Screening(cache, device=args.device))
    if args.check:
        app.initialize(check_only=True)
        if app.startup_error:
            sys.exit(app.startup_error)
        device = f" ({runtime.device})" if runtime.device else ""
        print(f"{runtime.name} cache and runtime dependencies are available{device}.")
        return

    origins = {value.strip() for value in args.origins.split(",") if value.strip()}
    with create_server(app, args.port, origins) as server:
        Thread(target=app.initialize, daemon=True).start()
        print(f"Ideogram {runtime.name} listening on 127.0.0.1:{server.server_port}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
