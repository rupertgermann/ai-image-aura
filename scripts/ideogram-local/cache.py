"""Revisions shared by setup and the offline adapter."""

import argparse
from dataclasses import dataclass
from pathlib import Path

MODEL_ID = "ideogram-4.6-dev"
NATIVE = "ideogram-native"
BF16 = "ideogram-bf16"
NF4 = "ideogram-nf4"
RUNTIMES = (NATIVE, BF16, NF4)
IDEOGRAM_REVISION = "8d4685de27e2ba222dee8c757842c923f4cbb67d"
DIFFUSERS_REVISION = "7db8167bea15e9ee2db2dc23d0436ddfa6f719a8"


@dataclass(frozen=True)
class Snapshot:
    repo: str
    revision: str
    files: tuple[str, ...]
    sizes: tuple[tuple[str, int], ...] = ()

    def path(self, cache: Path) -> Path:
        return cache / "hub" / ("models--" + self.repo.replace("/", "--")) / "snapshots" / self.revision

    def missing(self, cache: Path) -> str | None:
        root = self.path(cache)
        sizes = dict(self.sizes)
        for name in self.files:
            path = root / name
            try:
                size = path.stat().st_size if path.is_file() else 0
            except OSError:
                return name
            if not size or (name in sizes and size != sizes[name]):
                return name
        return None


TOKENIZER = Snapshot(
    "Qwen/Qwen3-VL-8B-Instruct", "0c351dd01ed87e9c1b53cbc748cba10e6187ff3b",
    ("config.json", "tokenizer.json", "tokenizer_config.json"),
)
TEXT_GUARD = Snapshot(
    "Qwen/Qwen3Guard-Gen-0.6B", "fada3b2f655b89601929198343c94cd2f64d93cc",
    ("config.json", "generation_config.json", "model.safetensors", "tokenizer.json", "tokenizer_config.json"),
    (("model.safetensors", 1503300328), ("tokenizer.json", 11422654)),
)
IMAGE_GUARD = Snapshot(
    "AIML-TUDA/LlavaGuard-v1.2-0.5B-OV-hf", "57077f45a9391724973c824318d48ffb7bdca07a",
    ("chat_template.json", "config.json", "generation_config.json", "model.safetensors",
     "preprocessor_config.json", "processor_config.json", "tokenizer.json", "tokenizer_config.json",
     "video_processor/preprocessor_config.json"),
    (("model.safetensors", 1787445680),),
)
MAGIC = tuple(f"magic_prompt_lora/{file}" for file in (
    "adapter_config.json", "adapter_model.safetensors", "chat_template.jinja", "generation_config.json",
    "lm_head.safetensors", "processor_config.json", "system_prompts.json", "tokenizer.json", "tokenizer_config.json",
))
MAGIC_SIZES = (("magic_prompt_lora/adapter_model.safetensors", 1679911936),
               ("magic_prompt_lora/lm_head.safetensors", 1244659808))
MODEL_FILES = (
    "model_index.json", "scheduler/scheduler_config.json", "text_encoder/config.json", "tokenizer/chat_template.jinja",
    "tokenizer/tokenizer.json", "tokenizer/tokenizer_config.json", "transformer/config.json",
    "transformer/diffusion_pytorch_model.safetensors.index.json",
    "transformer/diffusion_pytorch_model-00001-of-00002.safetensors",
    "transformer/diffusion_pytorch_model-00002-of-00002.safetensors",
    "vae/config.json", "vae/diffusion_pytorch_model.safetensors",
)
MODELS = {
    BF16: Snapshot("ideogram-ai/Ideogram-4.6-dev", "3293483fef40536b15b2edbb9696ecb870432493",
                   MODEL_FILES + ("text_encoder/model.safetensors",), (
                       ("text_encoder/model.safetensors", 16289676216),
                       ("transformer/diffusion_pytorch_model-00001-of-00002.safetensors", 9968337928),
                       ("transformer/diffusion_pytorch_model-00002-of-00002.safetensors", 8595041952),
                       ("vae/diffusion_pytorch_model.safetensors", 168121390),
                   )),
    NF4: Snapshot("ideogram-ai/Ideogram-4.6-dev-nf4", "9de727a4a8b9a99fc1af7cabea5eeef5e132f1bf",
                  MODEL_FILES + ("transformer/nf4_keep_bf16.json", "text_encoder/model.safetensors.index.json",
                                 "text_encoder/model-00001-of-00002.safetensors",
                                 "text_encoder/model-00002-of-00002.safetensors"), (
                      ("text_encoder/model-00001-of-00002.safetensors", 4991981264),
                      ("text_encoder/model-00002-of-00002.safetensors", 491811508),
                      ("transformer/diffusion_pytorch_model-00001-of-00002.safetensors", 4982693448),
                      ("transformer/diffusion_pytorch_model-00002-of-00002.safetensors", 701590206),
                      ("vae/diffusion_pytorch_model.safetensors", 168121390),
                  )),
}


def download(runtime: str, cache: Path) -> None:
    from huggingface_hub import snapshot_download

    snapshots = [TEXT_GUARD, IMAGE_GUARD]
    snapshots.append(TOKENIZER if runtime == NATIVE else MODELS[runtime])
    for snapshot in snapshots:
        gated = snapshot in MODELS.values()
        files = snapshot.files + (MAGIC if gated else ())
        print(f"Caching {snapshot.repo} at {snapshot.revision}", flush=True)
        snapshot_download(snapshot.repo, revision=snapshot.revision, cache_dir=cache / "hub",
                          allow_patterns=list(files), token=gated)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Cache the pinned Ideogram runtime weights")
    parser.add_argument("--runtime", required=True, choices=RUNTIMES)
    parser.add_argument("--cache-dir", required=True, type=Path)
    args = parser.parse_args()
    download(args.runtime, args.cache_dir)
