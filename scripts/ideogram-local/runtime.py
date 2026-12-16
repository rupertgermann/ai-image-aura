"""Local implementations behind the one public Ideogram model ID."""

import base64
import hashlib
import http.client
import io
import json
import re
import time
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit

from cache import BF16, DIFFUSERS_REVISION, IDEOGRAM_REVISION, MAGIC, MAGIC_SIZES, MODELS
from cache import NATIVE, NF4, TOKENIZER, Snapshot

DEFAULT_SAMPLING = {"steps": 12, "guidanceScale": 1.0, "mu": 1.25, "std": 2.25, "alpha": 0.25}
MAX_TEXT_TOKENS = 2048


class RuntimeUnavailable(RuntimeError):
    pass


def png_bytes(image) -> bytes:
    output = io.BytesIO()
    image.save(output, format="PNG")
    return output.getvalue()


class NativeClient:
    def __init__(self, base_url: str, key: str):
        url = urlsplit(base_url)
        if (url.scheme != "http" or url.hostname != "127.0.0.1" or not url.port
                or url.path not in ("", "/") or url.username or url.query or url.fragment):
            raise ValueError("--native-url must be http://127.0.0.1:PORT.")
        if not re.fullmatch(r"[a-zA-Z0-9_-]+", key):
            raise ValueError("The native server key file must contain one URL-safe key.")
        self.port = url.port
        self.key = key

    def request(self, path: str, body: dict | None = None) -> dict:
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30 if body is not None else 5)
        try:
            headers = {"Authorization": f"Bearer {self.key}", "Content-Type": "application/json"}
            connection.request("GET" if body is None else "POST", path,
                               None if body is None else json.dumps(body, ensure_ascii=False).encode(), headers)
            with connection.getresponse() as response:
                if not 200 <= response.status < 300:
                    raise RuntimeUnavailable(f"The local sd-server returned HTTP {response.status}. Check its model and logs.")
                # One maximum-size RGB PNG, base64 encoded, stays under this limit.
                limit = 96 * 1024 * 1024
                raw = response.read(limit + 1)
                if len(raw) > limit:
                    raise ValueError("Native response exceeded its maximum size")
                data = json.loads(raw)
            if not isinstance(data, dict):
                raise ValueError("Invalid native response")
            return data
        except (OSError, http.client.HTTPException, ValueError) as error:
            raise RuntimeUnavailable("The local sd-server is unavailable. Restart the Ideogram route.") from error
        finally:
            connection.close()

    def check(self) -> None:
        status = self.request("/sdcpp/v1/capabilities")
        runtime = status.get("runtime")
        if status.get("current_mode") != "img_gen" or not isinstance(runtime, dict) or runtime.get("state") != "configured":
            raise RuntimeUnavailable("The native Ideogram model is missing from sd-server. Check its weights and restart.")

    def render(self, caption: str, references: list, size: tuple[int, int], seed: int, steps: int):
        from PIL import Image

        job = self.request("/sdcpp/v1/img_gen", {
            "prompt": caption,
            "ref_images": [base64.b64encode(png_bytes(image)).decode() for image in references],
            "width": size[0], "height": size[1], "seed": seed, "batch_count": 1,
            "sample_params": {
                "sample_method": "euler", "scheduler": "logit_normal", "sample_steps": steps, "guidance": {"txt_cfg": 1.0},
            },
            "output_format": "png", "embed_image_metadata": False,
        })
        job_id = job.get("id")
        if not isinstance(job_id, str) or not re.fullmatch(r"[a-zA-Z0-9_-]+", job_id):
            raise RuntimeUnavailable("The local sd-server did not return an image job ID.")
        path = f"/sdcpp/v1/jobs/{job_id}"
        deadline = time.monotonic() + 1800
        while time.monotonic() < deadline:
            response = self.request(path)
            status = response.get("status")
            if status == "completed":
                try:
                    encoded = response["result"]["images"][0]["b64_json"]
                    with Image.open(io.BytesIO(base64.b64decode(encoded, validate=True)), formats=("PNG",)) as image:
                        return image.convert("RGB")
                except (KeyError, IndexError, TypeError, ValueError, OSError) as error:
                    raise RuntimeUnavailable("The local sd-server returned an invalid image.") from error
            if status not in ("queued", "generating"):
                raise RuntimeUnavailable("Native Ideogram inference failed. Check the sd-server logs.")
            time.sleep(0.35)
        self.request(f"{path}/cancel", {})
        raise RuntimeUnavailable("Native Ideogram inference timed out.")


@lru_cache(maxsize=32)
def adapter_revision(path: Path, size: int, modified_ns: int) -> str:
    # Size and mtime invalidate the digest when the operator replaces an adapter.
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


@dataclass(frozen=True)
class ImageAdapter:
    path: Path
    revision: str
    caption_dropout: bool

    @property
    def id(self) -> str:
        return self.path.stem

    def report(self) -> dict:
        return {"id": self.id, "revision": self.revision, "captionDropout": self.caption_dropout}


class Runtime:
    def __init__(self, name: str, cache: Path, *, device: str = "auto", native: NativeClient | None = None,
                 native_revision: str = "", native_weights: str = ""):
        self.name = name
        self.cache = cache
        self.requested_device = device
        self.device = None
        self.native = native
        self.snapshot = MODELS.get(name)
        self.runtime_revision = {
            NATIVE: native_revision, BF16: f"diffusers:{DIFFUSERS_REVISION}+ideogram:{IDEOGRAM_REVISION}",
            NF4: IDEOGRAM_REVISION,
        }[name]
        self.weight_revision = self.snapshot.revision if self.snapshot else native_weights
        self.tokenizer = None
        self.pipeline = None
        self.magic_prompt = None

    @property
    def magic_available(self) -> bool:
        if self.snapshot is None:
            return False
        magic = Snapshot(self.snapshot.repo, self.snapshot.revision, MAGIC, MAGIC_SIZES)
        return magic.missing(self.cache) is None

    def features(self) -> dict:
        return {
            "generation": True,
            "edits": True,
            "magicPrompt": self.magic_available,
            "snapback": self.name != NATIVE,
            "imageLora": self.name == BF16,
            "samplingSteps": True,
            "advancedSampling": self.name != NATIVE,
            "editExactSize": self.name != NATIVE,
        }

    def adapters(self) -> list[ImageAdapter]:
        adapters = []
        if self.name != BF16:
            return adapters
        for path in sorted((self.cache / "adapters").glob("*.safetensors")):
            if not path.is_file() or not re.fullmatch(r"[a-zA-Z0-9._-]+", path.stem):
                continue
            try:
                meta = path.with_suffix(".json")
                config = json.loads(meta.read_text()) if meta.is_file() else {}
                if not isinstance(config, dict) or type(config.get("captionDropout", False)) is not bool:
                    continue
                stat = path.stat()
                if stat.st_size:
                    revision = adapter_revision(path, stat.st_size, stat.st_mtime_ns)
                    adapters.append(ImageAdapter(path, revision, config.get("captionDropout", False)))
            except (OSError, ValueError):
                continue
        return adapters

    def initialize(self) -> None:
        if self.tokenizer is not None:
            return
        snapshot = self.snapshot or TOKENIZER
        if missing := snapshot.missing(self.cache):
            raise RuntimeUnavailable(f"Missing {snapshot.repo} component {missing}. Run Ideogram setup.")
        try:
            import torch
            from ideogram4 import check_sizes
            from ideogram4.caption_verifier import CaptionVerifier
            from transformers import AutoTokenizer

            if self.name != NATIVE:
                import cv2
                if not hasattr(cv2, "cvtColor"):
                    raise RuntimeUnavailable("OpenCV is missing the Snapback color conversion.")
            if self.name == BF16:
                from diffusers import Ideogram46Pipeline
                self.pipeline_type = Ideogram46Pipeline
            elif self.name == NF4:
                from ideogram4 import Ideogram4_6Pipeline
                self.pipeline_type = Ideogram4_6Pipeline
            if self.name != NATIVE:
                if self.requested_device == "auto":
                    self.device = "cuda" if torch.cuda.is_available() else (
                        "mps" if torch.backends.mps.is_available() else "cpu"
                    )
                else:
                    self.device = self.requested_device
                if self.name == NF4 and (self.device != "cuda" or not torch.cuda.is_available()):
                    raise RuntimeUnavailable("Ideogram NF4 requires a supported CUDA or ROCm GPU and PyTorch build.")
                if self.device == "cuda" and not torch.cuda.is_available():
                    raise RuntimeUnavailable("The installed PyTorch build cannot access a CUDA or ROCm GPU.")
                if self.device == "mps" and not torch.backends.mps.is_available():
                    raise RuntimeUnavailable("The installed PyTorch build cannot access Apple MPS.")
                # Check that the selected GPU supports the published model dtype.
                torch.ones(1, device=self.device, dtype=torch.bfloat16).add_(1)
            path = snapshot.path(self.cache)
            self.torch = torch
            self.check_sizes = check_sizes
            self.caption_verifier = CaptionVerifier()
            self.tokenizer = AutoTokenizer.from_pretrained(path / "tokenizer" if self.snapshot else path,
                                                           local_files_only=True, trust_remote_code=False)
        except RuntimeUnavailable:
            raise
        except Exception as error:
            raise RuntimeUnavailable(
                f"Could not initialize {self.name} ({type(error).__name__}). Check the device and rerun Ideogram setup."
            ) from error

    def validate_text(self, text: str, editing: bool, label: str) -> None:
        formatted = f"<|im_start|>user\n{text}<|im_end|>\n"
        if not editing:
            formatted += "<|im_start|>assistant\n"
        tokens = len(self.tokenizer(formatted, add_special_tokens=False, verbose=False).input_ids)
        if tokens > MAX_TEXT_TOKENS:
            raise ValueError(f"{label} uses {tokens} text tokens. Ideogram supports up to {MAX_TEXT_TOKENS}.")

    def load_pipeline(self):
        if self.pipeline is None:
            path = self.snapshot.path(self.cache)
            if self.name == BF16:
                self.pipeline = self.pipeline_type.from_pretrained(
                    path, local_files_only=True, use_safetensors=True, dtype=self.torch.bfloat16,
                    tokenizer=self.tokenizer,
                ).to(self.device)
            else:
                from ideogram4 import Ideogram4_6PipelineConfig
                self.pipeline = self.pipeline_type.from_pretrained(
                    config=Ideogram4_6PipelineConfig(weights_repo=str(path)),
                    device=self.device, dtype=self.torch.bfloat16,
                )
        return self.pipeline

    def expand(self, prompt: str, references: list, size: tuple[int, int], seed: int) -> str:
        from ideogram4 import Qwen3VlLoraMagicPrompt
        from ideogram4.lora_magic_prompt import lowest_terms_aspect

        if self.magic_prompt is None:
            self.magic_prompt = Qwen3VlLoraMagicPrompt.from_pipeline(
                self.load_pipeline(), str(self.snapshot.path(self.cache)),
            )
        self.magic_prompt.seed = seed
        return self.magic_prompt.expand(prompt, aspect_ratio=lowest_terms_aspect(*size),
                                        reference_images=references or None)

    def render(self, caption: str, references: list, target: tuple[int, int], size: tuple[int, int] | None,
               seed: int, sampling: dict, snapback: bool, adapter: ImageAdapter | None, strength: float):
        if self.name == NATIVE:
            return self.native.render(caption, references, target, seed, sampling["steps"])
        pipe = self.load_pipeline()
        width, height = size if size else (None, None)
        common = {"reference_images": [references] if references else None,
                  "width": width, "height": height, "snapback": snapback}
        if self.name == NF4:
            return pipe(
                caption, **common, num_steps=sampling["steps"], seed=seed, mu=sampling["mu"],
                std=sampling["std"], alpha=sampling["alpha"], raise_on_caption_issues=False,
            )[0]

        pipe.register_to_config(mu=sampling["mu"], std=sampling["std"], alpha=sampling["alpha"])
        try:
            if adapter:
                pipe.load_lora_weights(str(adapter.path), adapter_name="aura-image", local_files_only=True,
                                       use_safetensors=True)
                pipe.set_adapters(["aura-image"], adapter_weights=[strength])
            return pipe(
                caption, **common, num_inference_steps=sampling["steps"],
                guidance_scale=sampling["guidanceScale"], negative_prompt=sampling.get("negativePrompt"),
                # A CPU generator makes the BF16 path independent of MPS generator support.
                generator=self.torch.Generator(device="cpu").manual_seed(seed),
            ).images[0]
        finally:
            if adapter:
                try:
                    pipe.unload_lora_weights()
                except Exception:
                    # Recreate the pipeline if a partial adapter load left it inconsistent.
                    self.pipeline = None
                    self.magic_prompt = None
                    raise
