#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cache_dir=""
runtime=""
while [[ $# -gt 0 ]]; do
    case "$1" in
        --cache-dir) cache_dir="${2:?Missing --cache-dir value}"; shift 2 ;;
        --runtime) runtime="${2:?Missing --runtime value}"; shift 2 ;;
        *) printf 'Unknown option: %s\n' "$1" >&2; exit 2 ;;
    esac
done
if [[ -z "$cache_dir" || ! "$runtime" =~ ^ideogram-(native|bf16|nf4)$ ]]; then
    printf 'Usage: %s --cache-dir PATH --runtime ideogram-native|ideogram-bf16|ideogram-nf4\n' "$0" >&2
    exit 2
fi

if [[ ! -x "$cache_dir/venv/bin/python" ]]; then
    "${AURA_IDEOGRAM_PYTHON:-python3.12}" -m venv "$cache_dir/venv"
fi
python="$cache_dir/venv/bin/python"
pins="$("$python" -B -c "import sys; sys.path.insert(0, sys.argv[1]); from cache import IDEOGRAM_REVISION, DIFFUSERS_REVISION; print(IDEOGRAM_REVISION, DIFFUSERS_REVISION)" "$here")"
read -r ideogram_revision diffusers_revision <<< "$pins"

# CUDA and ROCm builds are selected by their published PyTorch wheel index.
if [[ -n "${AURA_IDEOGRAM_TORCH_INDEX:-}" ]]; then
    "$python" -m pip install --index-url "$AURA_IDEOGRAM_TORCH_INDEX" 'torch==2.11.0' 'torchvision==0.26.0'
fi
"$python" -m pip install 'torch==2.11.0' 'torchvision==0.26.0' 'transformers==5.27.0' \
    'pillow==13.0.0' 'accelerate==1.16.0' 'peft==0.22.0' 'opencv-python-headless==4.13.0.92' \
    'safetensors==0.8.0' 'huggingface_hub==2.6.0' 'bitsandbytes==0.50.2' 'einops==0.8.2' \
    'sentencepiece==0.2.3' 'requests==2.34.2'
"$python" -m pip install --no-deps "https://codeload.github.com/ideogram-oss/ideogram4.6/tar.gz/$ideogram_revision"
if [[ "$runtime" == ideogram-bf16 ]]; then
    "$python" -m pip install "https://codeload.github.com/huggingface/diffusers/tar.gz/$diffusers_revision"
fi
if [[ "$runtime" == ideogram-nf4 ]]; then
    "$python" -B - <<'PY'
import torch
if not torch.cuda.is_available():
    raise SystemExit("Ideogram NF4 requires a supported CUDA or ROCm GPU and PyTorch build.")
PY
fi

"$python" -B "$here/cache.py" --runtime "$runtime" --cache-dir "$cache_dir"
"$python" -B "$here/server.py" --runtime "$runtime" --cache-dir "$cache_dir" --check
