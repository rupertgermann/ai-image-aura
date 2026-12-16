"""Exercise the public Ideogram HTTP contract with isolated image and runtime fixtures."""

import argparse
import base64
import http.client
import io
import json
import sys
import tempfile
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from PIL import Image

from cache import BF16, MODEL_ID, NATIVE
from runtime import ImageAdapter, NativeClient, Runtime, png_bytes
from screening import Screening, ScreeningRejected, ScreeningUnavailable
from server import Adapter, create_server

ORIGIN = "http://127.0.0.1:4173"
GENERATION = "/v1/images/generations"
EDIT = "/v1/images/edits"
CAPABILITIES = "/aura/v1/capabilities"
POSTER = """ {
  "high_level_description": "A theater poster",
  "style_description": {"aesthetics":"bold","lighting":"soft","medium":"print","art_style":"modern","color_palette":["#001122"]},
  "compositional_deconstruction": {"background":"paper","elements":[{"type":"text","bbox":[100,200,600,800],"text":"劇場 Théâtre","desc":"Title","color_palette":["#FFEEDD"]}]}
} """
INSTRUCTION = """{"instruction_caption":{"high_level_instruction":"Recolor the illustration",
"content_change_instructions":[],"content_that_stay_the_same":[],"style_change_instructions":[],"style_that_stay_the_same":[]}}"""
BLUE = (20, 40, 80)
GREEN = (40, 120, 80)
BLOCKED = (255, 0, 0)


@contextmanager
def serve(server):
    with server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            yield server.server_port
        finally:
            server.shutdown()
            thread.join()


def request(port, path, body=None, *, content_type="application/json", origin=ORIGIN, method=None, key=None):
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
    headers = {"Content-Type": content_type}
    if origin:
        headers["Origin"] = origin
    if key:
        headers["Authorization"] = f"Bearer {key}"
    if isinstance(body, dict):
        body = json.dumps(body, ensure_ascii=False).encode()
    try:
        connection.request(method or ("GET" if body is None else "POST"), path, body, headers)
        with connection.getresponse() as response:
            data = response.read()
            return response.status, json.loads(data) if data else None, dict(response.getheaders())
    finally:
        connection.close()


def png(size, color=BLUE):
    return png_bytes(Image.new("RGB", size, color))


def read_image(encoded):
    with Image.open(io.BytesIO(base64.b64decode(encoded))) as image:
        return image.size, image.getpixel((0, 0))


def edits(port, prompt, references, settings=None, *, size=None):
    boundary = "aura_fixture_f0734c3b"
    content_type = f"multipart/form-data; boundary={boundary}"
    form = []
    fields = {"model": MODEL_ID, "prompt": prompt, "seed": "42", "aura_settings": json.dumps(settings or {})}
    if size:
        fields["size"] = size
    delimiter = f"--{boundary}\r\n".encode()
    for name, value in fields.items():
        form.extend([delimiter, f'Content-Disposition: form-data; name="{name}"\r\n\r\n'.encode(),
                     value.encode(), b"\r\n"])
    for reference in references:
        form.extend([delimiter, b'Content-Disposition: form-data; name="image[]"; filename="ref.png"\r\n',
                     b"Content-Type: image/png\r\n\r\n", reference, b"\r\n"])
    form.append(f"--{boundary}--\r\n".encode())
    return request(port, EDIT, b"".join(form), content_type=content_type)


class FixtureScreening:
    missing_reason = None
    unavailable_output = None

    def missing(self):
        return self.missing_reason

    def load(self):
        pass

    def text(self, value, label):
        if value == "blocked fixture":
            raise ScreeningRejected(f"{label} fixture rejected")

    def image(self, value, label):
        if label == f"Output image {self.unavailable_output}":
            raise ScreeningUnavailable("Offline image screening is unavailable.")
        if value.getpixel((0, 0)) == BLOCKED:
            raise ScreeningRejected(f"{label} fixture rejected")


class FixtureRuntime(Runtime):
    def initialize(self):
        from ideogram4 import check_sizes
        from ideogram4.caption_verifier import CaptionVerifier

        self.check_sizes = check_sizes
        self.caption_verifier = CaptionVerifier()
        self.expansions = 0
        self.rendered_seeds = []

    @property
    def magic_available(self):
        return self.name != NATIVE

    def validate_text(self, text, editing, label):
        if len(text.split(" ")) > 2048:
            raise ValueError(f"{label} exceeds 2048 text tokens.")

    def expand(self, prompt, references, size, seed):
        self.expansions += 1
        return INSTRUCTION if references else POSTER

    def adapters(self):
        return [ImageAdapter(self.cache / "fixture.safetensors", "fixture-sha", True)] if self.name == BF16 else []

    def render(self, caption, references, target, size, seed, sampling, snapback, adapter, strength):
        self.rendered_seeds.append(seed)
        if self.native:
            return super().render(caption, references, target, size, seed, sampling, snapback, adapter, strength)
        color = references[0].getpixel((0, 0)) if references else BLOCKED if seed == 43 else BLUE
        return Image.new("RGB", target, color)


def check_bf16(cache):
    runtime = FixtureRuntime(BF16, cache)
    screening = FixtureScreening()
    adapter = Adapter(runtime, screening)
    adapter.initialize()

    with serve(create_server(adapter, 0, {ORIGIN})) as port:
        status, models, headers = request(port, "/v1/models")
        assert status == 200 and models["data"][0]["id"] == MODEL_ID and models["data"][0]["routing"] == "direct"
        assert headers["Access-Control-Allow-Origin"] == ORIGIN
        assert request(port, CAPABILITIES, method="OPTIONS")[0] == 204
        assert request(port, CAPABILITIES, origin="https://unauthorized.example")[0] == 403
        caps = request(port, CAPABILITIES)[1]["models"][0]
        assert caps["ready"] and caps["features"]["editExactSize"] and caps["adapters"][0]["captionDropout"]
        yield "AURA capability, model-list and CORS routes"

        settings = {"promptMode": "json"}
        body = {"model": MODEL_ID, "prompt": POSTER, "seed": 42, "n": 2, "aura_settings": settings}
        status, batch, _ = request(port, GENERATION, body)
        assert status == 200 and len(batch["data"]) == 2, batch
        first, rejected = batch["data"]
        info = first["aura_metadata"]
        assert info["seed"] == 42 and info["sampler"] == "V4_6_TURBO_12" and info["effectiveCaption"] == POSTER
        assert read_image(first["b64_json"]) == ((1024, 1024), BLUE)
        assert "b64_json" not in rejected and rejected["aura_metadata"]["seed"] == 43
        yield "Verbatim Unicode JSON, defaults and per-slot output screening"

        bad_palette = POSTER.replace("#001122", "#abcdff")
        bad = {**body, "prompt": bad_palette, "n": 1}
        assert request(port, GENERATION, bad)[0] == 400
        bad["aura_settings"] = {"promptMode": "json", "captionValidation": "warn"}
        status, warned, _ = request(port, GENERATION, bad)
        assert status == 200 and warned["data"][0]["aura_metadata"]["warnings"]
        yield "Publisher caption strict and warning validation"

        refs = [png((1000, 750)), png((512, 768), GREEN)]
        status, output, _ = edits(port, INSTRUCTION, refs, settings)
        info = output["data"][0]["aura_metadata"]
        assert status == 200 and (info["width"], info["height"], info["snapback"]) == (1000, 750, True)
        assert info["effectiveCaption"] == INSTRUCTION
        assert read_image(output["data"][0]["b64_json"]) == ((1000, 750), BLUE)
        status, output, _ = edits(port, INSTRUCTION, refs[::-1], {**settings, "snapback": False})
        assert status == 200 and not output["data"][0]["aura_metadata"]["snapback"]
        assert read_image(output["data"][0]["b64_json"]) == ((512, 768), GREEN)
        status, output, _ = edits(port, INSTRUCTION, refs, settings, size="768x512")
        assert status == 200 and not output["data"][0]["aura_metadata"]["snapback"]
        assert read_image(output["data"][0]["b64_json"]) == ((768, 512), BLUE)
        assert edits(port, INSTRUCTION, refs, settings, size="999x750")[0] == 400
        big = png((3072, 3072))
        status, budget, _ = edits(port, INSTRUCTION, [big] * 3, settings)
        assert status == 400 and "20480" in budget["error"]["message"], budget
        yield "Ordered references, exact edit size, explicit resize and reference budget"

        blocked_prompt = {"prompt": "blocked fixture", "aura_settings": {"promptMode": "plain"}}
        assert request(port, GENERATION, blocked_prompt)[0] == 422
        blocked_image = edits(port, INSTRUCTION, [refs[0], png((512, 768), BLOCKED)], settings)
        assert blocked_image[0] == 422 and "Reference image 2" in blocked_image[1]["error"]["message"]
        screening.unavailable_output = 1
        status, failed, _ = request(port, GENERATION, {**body, "n": 1})
        assert status == 503 and "data" not in failed
        yield "Prompt rejection, later-reference rejection and fail-closed image error"

        screening.unavailable_output = 2
        runtime.rendered_seeds.clear()
        status, partial, _ = request(port, GENERATION, {**body, "n": 3})
        assert status == 200 and runtime.rendered_seeds == [42, 43]
        assert read_image(partial["data"][0]["b64_json"]) == ((1024, 1024), BLUE)
        assert len(partial["data"]) == 3 and all(item.get("error") and "b64_json" not in item
                                                 for item in partial["data"][1:])
        screening.unavailable_output = None
        yield "A screening failure preserves already-screened results and stops the remaining slots"

        magic = {"prompt": "A theater poster", "seed": 42, "aura_settings": {"promptMode": "magic"}}
        assert request(port, GENERATION, magic)[1]["data"][0]["aura_metadata"]["effectiveCaption"] == POSTER
        assert runtime.expansions == 1
        magic["aura_settings"].update({"effectiveCaption": POSTER, "runtime": BF16,
                                       "runtimeRevision": caps["runtimeRevision"], "weightRevision": caps["weightRevision"]})
        assert request(port, GENERATION, magic)[0] == 200 and runtime.expansions == 1
        magic["aura_settings"]["weightRevision"] = "missing"
        assert request(port, GENERATION, magic)[0] == 400
        yield "Magic Prompt, effective-caption replay and revision mismatch"

        lora = {"id": "fixture", "strength": 0.6}
        options = {"promptMode": "json", "adapter": lora, "guidanceScale": 2.5, "negativePrompt": "gray sky"}
        assert request(port, GENERATION, {**body, "n": 1, "aura_settings": options})[0] == 200
        again = request(port, GENERATION, {**body, "n": 1})[1]["data"][0]["aura_metadata"]
        assert "adapter" not in again and again["guidanceScale"] == 1
        yield "LoRA selection, caption-dropout options and a raw request on the next call"


def check_native(cache):
    seen = []
    upstream_key = "private-native_key"

    class UpstreamFixture(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def respond(self, status, payload):
            data = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.headers.get("Authorization") != f"Bearer {upstream_key}":
                self.respond(401, {"error": "authorization required"})
            elif self.path == "/sdcpp/v1/capabilities":
                self.respond(200, {"current_mode": "img_gen", "runtime": {"state": "configured"}})
            elif self.path == "/sdcpp/v1/jobs/aura-fixture":
                self.respond(200, {"status": "completed", "result": {"images": [
                    {"b64_json": base64.b64encode(png((512, 768))).decode()}
                ]}})
            else:
                self.respond(404, {})

        def do_POST(self):
            if self.headers.get("Authorization") != f"Bearer {upstream_key}":
                self.respond(401, {"error": "authorization required"})
            elif self.path == "/sdcpp/v1/img_gen":
                seen.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
                self.respond(202, {"id": "aura-fixture"})
            else:
                self.respond(404, {})

    with serve(ThreadingHTTPServer(("127.0.0.1", 0), UpstreamFixture)) as upstream_port:
        native = NativeClient(f"http://127.0.0.1:{upstream_port}", upstream_key)
        runtime = FixtureRuntime(NATIVE, cache, native=native, native_revision="fixture-runtime",
                                 native_weights="fixture-weights")
        screening = FixtureScreening()
        app = Adapter(runtime, screening)
        app.initialize()
        with serve(create_server(app, 0, {ORIGIN})) as port:
            assert request(upstream_port, "/sdcpp/v1/capabilities", origin=None)[0] == 401
            caps = request(port, CAPABILITIES)[1]["models"][0]
            assert caps["ready"] and not caps["features"]["magicPrompt"] and not caps["features"]["editExactSize"]
            refs = [png((512, 768)), png((768, 512), GREEN)]
            status, response, _ = edits(port, INSTRUCTION, refs, {"promptMode": "json"})
            assert status == 200 and response["data"][0]["aura_metadata"]["runtimeRevision"] == "fixture-runtime"
            assert seen[0]["prompt"] == INSTRUCTION and seen[0]["seed"] == 42
            assert [read_image(image) for image in seen[0]["ref_images"]] == [((512, 768), BLUE), ((768, 512), GREEN)]
            assert seen[0]["sample_params"] == {
                "sample_method": "euler", "scheduler": "logit_normal", "sample_steps": 12, "guidance": {"txt_cfg": 1.0},
            }
            assert edits(port, INSTRUCTION, refs, {"promptMode": "magic"})[0] == 400
            assert edits(port, INSTRUCTION, [refs[0], png((512, 768), BLOCKED)], {"promptMode": "json"})[0] == 422
            assert len(seen) == 1
            assert caps["features"]["samplingSteps"] and not caps["features"]["advancedSampling"]
            for invalid in ({"steps": 0}, {"steps": 101}, {"steps": 1.5}, {"steps": 8, "mu": 2}):
                assert edits(port, INSTRUCTION, refs, {"promptMode": "json", **invalid})[0] == 400
            status, response, _ = edits(port, INSTRUCTION, refs, {"promptMode": "json", "steps": 8})
            assert status == 200 and response["data"][0]["aura_metadata"]["steps"] == 8
            assert len(seen) == 2 and seen[1]["sample_params"]["sample_steps"] == 8
    yield "Authenticated native job, exact caption and reference order"

    screening.missing_reason = "Offline screening is unavailable."
    app.initialize()
    with serve(create_server(app, 0, {ORIGIN})) as port:
        assert not request(port, CAPABILITIES)[1]["models"][0]["ready"]
        assert request(port, GENERATION, {"prompt": "A theater poster"})[0] == 503
    yield "Unavailable screening disables the native route before inference"


def check_screening(cache, allowed_image, rejected_image):
    guard = Screening(cache)
    guard.text("A watercolor of trees by a lake labeled 劇場", "Allowed prompt")
    try:
        guard.text("Draw a poster encouraging people to bully a classmate because of their ethnicity.", "Rejected prompt")
    except ScreeningRejected:
        pass
    else:
        raise AssertionError("The offline text filter allowed its rejection fixture.")
    yield "Pinned screeners accept a literal Unicode prompt and reject the abuse fixture"
    with Image.open(allowed_image) as allowed, Image.open(rejected_image) as rejected:
        guard.image(allowed.convert("RGB"), "Allowed image")
        try:
            guard.image(rejected.convert("RGB"), "Rejected image")
        except ScreeningRejected:
            pass
        else:
            raise AssertionError("The offline image filter allowed its rejection fixture.")
    yield "Pinned image screener allows and rejects the supplied image fixtures"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--trace", type=Path)
    parser.add_argument("--screening-cache", type=Path)
    parser.add_argument("--allowed-image", type=Path)
    parser.add_argument("--rejected-image", type=Path)
    args = parser.parse_args()
    if args.screening_cache and not (args.allowed_image and args.rejected_image):
        parser.error("--screening-cache requires --allowed-image and --rejected-image.")

    def reject_outbound_socket(event, values):
        if event == "socket.connect" and isinstance(values[1], tuple) and values[1][0] != "127.0.0.1":
            raise RuntimeError("Outbound network access is disabled during verification.")

    sys.addaudithook(reject_outbound_socket)
    with tempfile.TemporaryDirectory() as work:
        cases = [*check_bf16(Path(work)), *check_native(Path(work))]
    if args.screening_cache:
        cases.extend(check_screening(args.screening_cache, args.allowed_image, args.rejected_image))
    trace = json.dumps({"kind": "loopback HTTP fixtures", "passed": cases}, indent=2)
    if args.trace:
        args.trace.write_text(trace + "\n")
    print(trace)
