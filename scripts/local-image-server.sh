#!/usr/bin/env bash
# Set up, run, and smoke-test local AURA image models. See docs/local-image-server.md.
#   scripts/local-image-server.sh setup [preset ...]  # default: qwen, turbo, klein
#   scripts/local-image-server.sh download all         # eight standard IDs, including both Qwen checkpoints
#   scripts/local-image-server.sh download [preset ...] # default: Krea, FLUX 3 and native Ideogram
#   scripts/local-image-server.sh manage               # interactively install or remove models
#   scripts/local-image-server.sh serve [preset ...]  # default: installed routes except MiniMax
#   scripts/local-image-server.sh start [preset]      # direct server (default: turbo)
#   scripts/local-image-server.sh test [model-id]      # default: qwen-image-2.1
#
# Presets: qwen turbo klein z-image-turbo krea-2-turbo moss-image-sft
#          flux-3-image-klein minimax-h3-image qwen-image-layered ideogram-4.6-dev
#          ideogram-bf16 ideogram-nf4
#
# MiniMax is opt-in only. Name minimax-h3-image explicitly and confirm authorization
# in the terminal for each download, setup, serve, start or test. The Community
# License excludes the EU, UK, South Korea and US. See docs/local-image-server.md.
# License: https://huggingface.co/MiniMaxAI/MiniMax-H3-Image/blob/main/LICENSE
# Request authorization: https://platform.minimax.io/console/license
#
# SD_HOME defaults to ~/sd-cpp. SD_HOST/SD_PORT default to 127.0.0.1:1234.
# SD_ORIGINS accepts comma-separated browser origins. BACKEND accepts metal, cuda, vulkan, cpu.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$SCRIPT_DIR/local-image-server.sh"
LOOPBACK="$SCRIPT_DIR/local-image-loopback.py"
SD_HOME="${SD_HOME:-$HOME/sd-cpp}"
[[ "$SD_HOME" = /* ]] || SD_HOME="$PWD/$SD_HOME"
MODELS="$SD_HOME/models"
HOST="${SD_HOST:-127.0.0.1}"
PORT="${SD_PORT:-1234}"
ORIGINS="${SD_ORIGINS:-http://localhost:5173,http://127.0.0.1:5173}"
QUANT="${QUANT:-Q4_K}"
TE_QUANT="${TE_QUANT:-Q4_K_M}"
# Upstream b167b94 changes the Qwen 2.1 schedule and breaks Turbo's max_shift override.
LEGACY_REF=88411ef1e0688ff2df1010aeeb5d92b2d8cea2be
NEW_REF=1f843098c1f25f432846aa7e4fc11011b53ff51c
MOSS_BUILD="$NEW_REF-moss-layout-v1"
OLD_PRESETS=(qwen turbo klein)
NEW_PRESETS=(z-image-turbo krea-2-turbo moss-image-sft flux-3-image-klein qwen-image-layered ideogram-4.6-dev)
STANDARD_PRESETS=("${OLD_PRESETS[@]}" "${NEW_PRESETS[@]}")
ALL_PRESETS=("${STANDARD_PRESETS[@]}" minimax-h3-image)
HF_PRESETS=(krea-2-turbo flux-3-image-klein ideogram-4.6-dev)
IDEOGRAM_ALTERNATES=(ideogram-bf16 ideogram-nf4)
LLAMA_SWAP_VERSION=256
LLAMA_SWAP="$SD_HOME/bin/llama-swap"
IDEOGRAM_CACHE="${IDEOGRAM_CACHE:-$SD_HOME/ideogram}"
IDEOGRAM_PYTHON="$IDEOGRAM_CACHE/venv/bin/python"
IDEOGRAM_SERVER="$SCRIPT_DIR/ideogram-local/server.py"

log() { printf '==> %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null || die "missing '$1' — install it first"; }

if [[ -z "${BACKEND:-}" ]]; then
    if [[ "$(uname)" == Darwin ]]; then BACKEND=metal
    elif command -v nvcc >/dev/null; then BACKEND=cuda
    else BACKEND=cpu
    fi
fi
case "$BACKEND" in metal|cuda|vulkan|cpu) ;; *) die "unknown BACKEND '$BACKEND'" ;; esac
[[ "$QUANT" =~ ^[[:alnum:]_]+$ && "$TE_QUANT" =~ ^[[:alnum:]_]+$ ]] || die "invalid QUANT or TE_QUANT"
[[ "$PORT" =~ ^[0-9]{1,5}$ ]] || die "invalid SD_PORT '$PORT'"
PORT=$((10#$PORT))
[[ "$PORT" -ge 1 && "$PORT" -le 65535 ]] || die 'SD_PORT must be 1–65535'

model_id() {
    case "$1" in
        qwen|turbo) echo qwen-image-2.1 ;;
        klein) echo flux-2-klein-4b ;;
        ideogram-bf16|ideogram-nf4) echo ideogram-4.6-dev ;;
        *) echo "$1" ;;
    esac
}

revision() {
    case "$1" in
        flux-3-image-klein|moss-image-sft|minimax-h3-image|ideogram-4.6-dev) echo "${SD_CPP_NEW_REF:-$NEW_REF}" ;;
        *) echo "${SD_CPP_REF:-$LEGACY_REF}" ;;
    esac
}

runtime_revision() {
    local ref
    ref="$(revision "$1")"
    if [[ "$1" == moss-image-sft && "$ref" == "$NEW_REF" ]]; then echo "$MOSS_BUILD"
    else echo "$ref"
    fi
}

# Fields are option, local filename, download source, bytes and source revision.
weight() { printf '%s|%s|%s|%s|%s\n' "$1" "$2" "https://huggingface.co/$3/resolve/$4/$5" "$6" "$4"; }

# Only the explicit download command fetches these checkpoints.
hf_weight() { printf '%s|%s|hf:%s:%s|%s|%s\n' "$1" "$2" "$3" "$5" "$6" "$4"; }

preset_weights() {
    local flux2_vae=(--vae flux2-vae.safetensors Comfy-Org/flux2-dev 9630c1b4b6e690497ae0c19bb6b1b35d4ebedcb7 split_files/vae/flux2-vae.safetensors 336213556)
    local qwen4_vl=(--llm Qwen3VL-4B-Instruct-Q4_K_M.gguf Qwen/Qwen3-VL-4B-Instruct-GGUF 1cd86afb9a95c410a6038ab3b40d8b578c892266 Qwen3VL-4B-Instruct-Q4_K_M.gguf 2497281664)
    local qwen8_size=0 qwen_base_size=0
    [[ "$TE_QUANT" != Q4_K_M ]] || qwen8_size=5027784800
    [[ "$QUANT" != Q4_K ]] || qwen_base_size=4197494816
    local qwen8_vl=(--llm "Qwen3VL-8B-Instruct-$TE_QUANT.gguf" Qwen/Qwen3-VL-8B-Instruct-GGUF f982a07559d4a2f6c8744d840bf6fccab30eea96 "Qwen3VL-8B-Instruct-$TE_QUANT.gguf" "$qwen8_size")
    case "$1" in
        qwen|turbo)
            if [[ "$1" == qwen ]]; then
                weight --diffusion-model "qwen_image_2.1-$QUANT.gguf" leejet/Qwen-Image-2.1-GGUF 0bca76da6edd8a18211e9717454615c1bbaaf6ed "qwen_image_2.1-$QUANT.gguf" "$qwen_base_size"
            else
                weight --diffusion-model qwen_image_2.1_turbo_Q8_0.gguf Abiray/Qwen-Image-2.1-viggle-4-steps-turbo-GGUF 0016110b769f6625b92098ab9e3f4906dba367f6 qwen_image_2.1_turbo_Q8_0.gguf 7591582496
            fi
            weight --vae qwen_image_2.1_vae_bf16.safetensors Comfy-Org/Qwen-Image-2.1 aacf31a6d48e707f352ecba714cee0680da3479b vae/qwen_image_2.1_vae_bf16.safetensors 675509688
            weight "${qwen8_vl[@]}"
            weight --llm_vision mmproj-Qwen3VL-8B-Instruct-F16.gguf Qwen/Qwen3-VL-8B-Instruct-GGUF f982a07559d4a2f6c8744d840bf6fccab30eea96 mmproj-Qwen3VL-8B-Instruct-F16.gguf 1159029824 ;;
        klein)
            weight --diffusion-model flux-2-klein-4b-Q8_0.gguf leejet/FLUX.2-klein-4B-GGUF 3b1f5a9dc3abb32238b053aeb3d823c30afdacbd flux-2-klein-4b-Q8_0.gguf 4300629440
            weight "${flux2_vae[@]}"
            weight --llm Qwen3-4B-Q4_K_M.gguf unsloth/Qwen3-4B-GGUF 22c9fc8a8c7700b76a1789366280a6a1ad1120 Qwen3-4B-Q4_K_M.gguf 2497281312 ;;
        z-image-turbo)
            weight --diffusion-model z_image_turbo-Q4_K.gguf leejet/Z-Image-Turbo-GGUF c61c0e422dc8b541b7548cf33a4ef8302b0f8085 z_image_turbo-Q4_K.gguf 3864250304
            weight --vae flux1-vae.safetensors Comfy-Org/z_image_turbo 6fc90a3b1b653e935a0d175e260736de25b84df5 split_files/vae/ae.safetensors 335304388
            weight --llm Qwen3-4B-Instruct-2507-Q4_K_M.gguf unsloth/Qwen3-4B-Instruct-2507-GGUF a06e946bb6b655725eafa393f4a9745d460374c9 Qwen3-4B-Instruct-2507-Q4_K_M.gguf 2497281120 ;;
        krea-2-turbo)
            hf_weight --diffusion-model Krea-2-Turbo-Q4_K_M.gguf realrebelai/KREA-2_GGUFs 9721c3ec932c43dff6dbb5793a816d9ad105277f TURBO/Krea-2-Turbo-Q4_K_M.gguf 7216993376
            weight "${qwen4_vl[@]}"
            weight --vae wan_2.1_vae.safetensors Comfy-Org/Wan_2.1_ComfyUI_repackaged d6258323e18f14c60d37899da97ca555f3118259 split_files/vae/wan_2.1_vae.safetensors 253815318 ;;
        moss-image-sft)
            weight --diffusion-model MOSS-Image-SFT-Q4_K.gguf leejet/MOSS-Image-SFT-GGUF 2df0cb525ccf55467c6f8a9ee52fa8310db23b34 MOSS-Image-SFT-Q4_K.gguf 3327400800
            weight "${flux2_vae[@]}"
            weight --llm Qwen3.5-9B-Q4_K_M.gguf unsloth/Qwen3.5-9B-GGUF 3885219b6810b007914f3a7950a8d1b469d598a5 Qwen3.5-9B-Q4_K_M.gguf 5680522464
            weight --tokenizer moss-qwen35-tokenizer.json OpenMOSS-Team/MOSS-Image-Base 85975793d8b3d432f1b6e27f352abaa4c2a4c0d3 tokenizer/tokenizer.json 19989325 ;;
        flux-3-image-klein)
            hf_weight --diffusion-model flux-3-image-klein.safetensors black-forest-labs/flux-3-image-klein 3b767ff9b5261d71645e2ec49d87d298d955238d model.safetensors 11097404512
            weight "${flux2_vae[@]}"
            weight "${qwen4_vl[@]}" ;;
        minimax-h3-image)
            hf_weight --diffusion-model minimax_h3_image_pruned_int8_convrot.safetensors Comfy-Org/MiniMax-H3-Image bacff39403ac8e4a4cb6e34d5a130455b3da3bf2 diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors 20979314802
            hf_weight --vae minimax_h3_image_vae_fp16.safetensors Comfy-Org/MiniMax-H3-Image bacff39403ac8e4a4cb6e34d5a130455b3da3bf2 vae/minimax_h3_image_vae_fp16.safetensors 1168505312
            hf_weight --llm qwen3vl_32b_minimax_h3_int8_convrot.safetensors Comfy-Org/MiniMax-H3-Image bacff39403ac8e4a4cb6e34d5a130455b3da3bf2 text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors 27141342152 ;;
        qwen-image-layered)
            weight --diffusion-model qwen-image-layered-Q4_K_M.gguf unsloth/Qwen-Image-Layered-GGUF 4bb0a560b7a8fb190b10498992ea39af5a80ff04 qwen-image-layered-Q4_K_M.gguf 12843358848
            weight --vae qwen_image_layered_vae.safetensors Comfy-Org/Qwen-Image-Layered 02130716aaf54a36f84c9fcfa8a373ab06284e2b split_files/vae/qwen_image_layered_vae.safetensors 253816616
            weight --llm Qwen2.5-VL-7B-Instruct.Q4_K_M.gguf mradermacher/Qwen2.5-VL-7B-Instruct-GGUF cfa2baa09946b211c107e6e104948987a64dd2c1 Qwen2.5-VL-7B-Instruct.Q4_K_M.gguf 4683072512 ;;
        ideogram-4.6-dev)
            hf_weight --diffusion-model ideogram_4.6_int8_convrot.safetensors ideogram-ai/Ideogram-4.6-dev-Comfy d93b2476272e07ca999f8931ed950b7d8691c2ac diffusion_models/ideogram_4.6_int8_convrot.safetensors 9588217306
            weight "${flux2_vae[@]}"
            weight "${qwen8_vl[@]}" ;;
    esac
}

weight_ready() {
    [[ -f "$1" && -s "$1" ]] || return 1
    [[ "$2" == 0 ]] && return 0
    local size
    if [[ "$(uname)" == Darwin ]]; then size="$(stat -Lf '%z' "$1")"
    else size="$(stat -Lc '%s' "$1")"
    fi
    [[ "$size" == "$2" ]]
}

# The public models directory from earlier installs is a read-only fallback for matching files.
weight_path() {
    local managed="$MODELS/.cache/$2/$1" existing="$MODELS/$1"
    if weight_ready "$managed" "$3"; then echo "$managed"
    elif [[ "$3" != 0 || ! -e "$existing.part" ]] && weight_ready "$existing" "$3"; then echo "$existing"
    else return 1
    fi
}

get_binary() {
    local ref legacy binary
    ref="$(runtime_revision "$1")"
    binary="$SD_HOME/builds/$ref/$BACKEND/bin/sd-server"
    if [[ -x "$binary" ]]; then echo "$binary"; return; fi
    [[ "$ref" != "$MOSS_BUILD" ]] || return 1
    legacy="$SD_HOME/stable-diffusion.cpp/build"
    [[ -x "$legacy/bin/sd-server" ]] || return 1
    [[ "$("$legacy/bin/sd-server" --version 2>/dev/null)" == *"commit ${ref:0:7}"* ]] || return 1
    local flag expected
    for flag in METAL CUDA VULKAN; do
        expected=OFF
        [[ "$(printf '%s' "$flag" | tr '[:upper:]' '[:lower:]')" != "$BACKEND" ]] || expected=ON
        grep -qx "SD_$flag:BOOL=$expected" "$legacy/CMakeCache.txt" 2>/dev/null || return 1
    done
    echo "$legacy/bin/sd-server"
}

ideogram_runtime() {
    case "$1" in
        ideogram-4.6-dev) echo ideogram-native ;;
        ideogram-bf16|ideogram-nf4) echo "$1" ;;
    esac
}

preset_error() {
    local option file url bytes rev
    if [[ "$1" != ideogram-bf16 && "$1" != ideogram-nf4 ]]; then
        get_binary "$1" >/dev/null || { echo "sd-server $(runtime_revision "$1") ($BACKEND) is missing"; return; }
    fi
    while IFS='|' read -r option file url bytes rev; do
        weight_path "$file" "$rev" "$bytes" >/dev/null || { echo "missing or incomplete $MODELS/$file"; return; }
    done < <(preset_weights "$1")
    local runtime
    runtime="$(ideogram_runtime "$1")"
    if [[ -n "$runtime" ]]; then
        [[ -x "$IDEOGRAM_PYTHON" ]] || { echo "the screened Ideogram runtime is missing at $IDEOGRAM_CACHE"; return; }
        if ! "$IDEOGRAM_PYTHON" -B "$IDEOGRAM_SERVER" --runtime "$runtime" --cache-dir "$IDEOGRAM_CACHE" --check >&2; then
            echo "Ideogram local screening is unavailable at $IDEOGRAM_CACHE"
        fi
    fi
}

preset_ready() { [[ -z "$(preset_error "$1" 2>/dev/null)" ]]; }

# Qwen base and Turbo share one route. An explicit QWEN_VARIANT selects its checkpoint.
select_qwen() {
    if [[ -n "${QWEN_VARIANT:-}" ]]; then echo "$QWEN_VARIANT"
    elif preset_ready turbo; then echo turbo
    else echo qwen
    fi
}

resolve_preset() {
    local preset="$1" candidate
    case "$preset" in qwen-image-2.1) preset="$(select_qwen)" ;; flux-2-klein-4b) preset=klein ;; esac
    for candidate in "${ALL_PRESETS[@]}" "${IDEOGRAM_ALTERNATES[@]}"; do
        if [[ "$candidate" == "$preset" ]]; then echo "$preset"; return; fi
    done
    die "unknown preset '$preset' (expected: ${ALL_PRESETS[*]} ${IDEOGRAM_ALTERNATES[*]})"
}

confirm_minimax() {
    [[ "$1" == minimax-h3-image ]] || return 0
    local answer
    cat >&2 <<'NOTICE'
MiniMax-H3-Image is disabled by default. Its Community License excludes the
EU, UK, South Korea and US, including use and display of outputs.
Check your authorization and comply with all applicable safeguards before proceeding.
License: https://huggingface.co/MiniMaxAI/MiniMax-H3-Image/blob/main/LICENSE
Request authorization: https://platform.minimax.io/console/license
NOTICE
    [[ -t 0 ]] || die "MiniMax requires confirmation in an interactive terminal."
    printf 'Type AUTHORIZED to confirm your use is authorized for this command: ' >&2
    IFS= read -r answer && [[ "$answer" == AUTHORIZED ]] || die "MiniMax authorization not confirmed."
}

check_variant() {
    local err
    err="$(preset_error "$1")"
    [[ -z "$err" ]] || die "$err. Run '$0 setup $1' and see docs/local-image-server.md."
}

single_frame_vae() {
    case "$1" in krea-2-turbo|qwen-image-layered) ;; *) return 0 ;; esac
    [[ "$BACKEND" == metal && "${SINGLE_FRAME_VAE:-1}" == 1 && "$(revision "$1")" == "$LEGACY_REF" ]] || return 0
    local option file url bytes rev source path
    while IFS='|' read -r option file url bytes rev; do
        [[ "$option" == --vae ]] || continue
        source="$(weight_path "$file" "$rev" "$bytes")"
        if path="$(python3 -B "$SCRIPT_DIR/single_frame_vae.py" "$source" "$MODELS/.cache/$rev")"; then
            log "$1 uses ${path##*/}"
            echo "$path"
        else
            log "Could not prepare single-frame VAE for $1. Using $file."
        fi
    done < <(preset_weights "$1")
}

preset_args() {
    local option file url bytes rev steps cfg extra=() vae="${2:-}"
    while IFS='|' read -r option file url bytes rev; do
        if [[ "$option" == --vae && -n "$vae" ]]; then
            printf '%s\n' "$option" "$vae"
        else
            printf '%s\n' "$option" "$(weight_path "$file" "$rev" "$bytes")"
        fi
    done < <(preset_weights "$1")
    case "$1" in
        qwen) steps=20; cfg=6.0 ;;
        turbo) steps=4; cfg=1.0; extra=(--extra-sample-args max_shift=0.6935) ;;
        klein) steps=4; cfg=1.0 ;;
        z-image-turbo) steps=8; cfg=1.0 ;;
        krea-2-turbo) steps=8; cfg=1.0; extra=(--flow-shift 1.15) ;;
        moss-image-sft) steps=20; cfg=3.0; extra=(--flow-shift 5) ;;
        flux-3-image-klein) steps=16; cfg=1.0 ;;
        minimax-h3-image) steps=6; cfg=1.0; extra=(--sigmas minimax-h3-image --rng cpu --vae-tiling) ;;
        qwen-image-layered) steps=6; cfg=2.5; extra=(--width 320 --height 320 --flow-shift 1.0) ;;
        ideogram-4.6-dev) steps=12; cfg=1.0; extra=(--scheduler logit_normal) ;;
    esac
    local offload_default=1
    [[ "$(uname)" != Darwin ]] || offload_default=0
    [[ "${FA:-1}" != 1 ]] || extra+=(--diffusion-fa)
    [[ "${OFFLOAD:-$offload_default}" != 1 ]] || extra+=(--offload-to-cpu)
    [[ "${VERBOSE:-0}" != 1 ]] || extra+=(-v)
    printf '%s\n' --cfg-scale "$cfg" --steps "${STEPS:-$steps}" --sampling-method euler ${extra[@]+"${extra[@]}"}
}

weight_revision() {
    local option file url bytes rev separator='' vae="${2:-}"
    while IFS='|' read -r option file url bytes rev; do
        if [[ "$option" == --vae && -n "$vae" ]]; then file="${vae##*/}"; fi
        printf '%s%s@%s' "$separator" "$file" "$rev"
        separator=,
    done < <(preset_weights "$1")
}

preset_metadata() {
    local runtime=sdcpp
    case "$1" in
        ideogram-4.6-dev) runtime=ideogram-native ;;
        ideogram-bf16|ideogram-nf4)
            "$IDEOGRAM_PYTHON" -B - "$SCRIPT_DIR/ideogram-local" "$1" <<'PY'
import json, sys
sys.path.insert(0, sys.argv[1])
from cache import BF16, DIFFUSERS_REVISION, IDEOGRAM_REVISION, MODELS
runtime = sys.argv[2]
print(json.dumps({'ready': True, 'runtime': runtime, 'weightRevision': MODELS[runtime].revision,
                  'runtimeRevision': DIFFUSERS_REVISION if runtime == BF16 else IDEOGRAM_REVISION}))
PY
            return ;;
    esac
    printf '{"runtime":"%s","runtimeRevision":"%s","weightRevision":"%s","ready":true}' \
        "$runtime" "$(runtime_revision "$1")" "$(weight_revision "$@")"
}

build_sd_server() (
    local ref="${1%%-*}" src dir stage flags=()
    src="$SD_HOME/builds/$ref/source"
    dir="$SD_HOME/builds/$1/$BACKEND"
    mkdir -p "$dir/bin"
    need git; need cmake
    if [[ ! -d "$src/.git" ]]; then
        git init -q "$src"
        git -C "$src" remote add origin https://github.com/leejet/stable-diffusion.cpp
    fi
    git -C "$src" cat-file -e "$ref^{commit}" 2>/dev/null || git -C "$src" fetch --depth 1 origin "$ref"
    git -C "$src" checkout --detach "$ref"
    git -C "$src" submodule update --init --recursive
    case "$BACKEND" in
        metal) flags=(-DSD_METAL=ON) ;;
        cuda) flags=(-DSD_CUDA=ON) ;;
        vulkan) flags=(-DSD_VULKAN=ON) ;;
    esac
    stage="$(mktemp -d "$dir/.build.XXXXXX")"
    trap 'rm -rf "$stage"' EXIT
    log "building sd-server $1 ($BACKEND)"
    if [[ "$1" == "$MOSS_BUILD" ]]; then
        # Keep the checkout and binary shared by FLUX 3 and Ideogram untouched.
        cp -R "$src" "$stage/source"
        src="$stage/source"
        git -C "$src" apply "$SCRIPT_DIR/moss-layout.patch"
    fi
    cmake -S "$src" -B "$stage" -DCMAKE_BUILD_TYPE=Release -DSD_SERVER_BUILD_FRONTEND=OFF "${flags[@]+"${flags[@]}"}"
    cmake --build "$stage" --config Release --parallel "${SD_BUILD_JOBS:-4}" --target sd-server
    [[ -x "$stage/bin/sd-server" ]] || die "build finished without sd-server"
    mv -f "$stage/bin/sd-server" "$dir/bin/sd-server"
)

install_llama_swap() (
    [[ ! -x "$LLAMA_SWAP" ]] || { log "have llama-swap"; return; }
    need curl
    local os arch stage
    os="$(uname | tr '[:upper:]' '[:lower:]')"
    arch="$(uname -m)"; [[ "$arch" != x86_64 ]] || arch=amd64; [[ "$arch" != aarch64 ]] || arch=arm64
    mkdir -p "$SD_HOME/bin"
    stage="$(mktemp -d "$SD_HOME/bin/.llama-swap.XXXXXX")"
    trap 'rm -rf "$stage"' EXIT
    log "installing llama-swap v$LLAMA_SWAP_VERSION"
    curl -fsSL "https://github.com/mostlygeek/llama-swap/releases/download/v$LLAMA_SWAP_VERSION/llama-swap_${LLAMA_SWAP_VERSION}_${os}_${arch}.tar.gz" \
        | tar -xz -C "$stage" llama-swap
    mv "$stage/llama-swap" "$LLAMA_SWAP"
)

download_weight() {
    local file="$1" url="$2" bytes="$3" ref="$4" target attempt
    if weight_path "$file" "$ref" "$bytes" >/dev/null; then log "have $file"; return; fi
    [[ "$url" != hf:* ]] || die "missing checkpoint $file. Run the download command again."
    need curl
    target="$MODELS/.cache/$ref/$file"
    mkdir -p "$(dirname "$target")"
    log "downloading $file"
    for attempt in 1 2 3 4 5; do
        if [[ "$bytes" != 0 ]] && weight_ready "$target.part" "$bytes"; then
            mv -f "$target.part" "$target"
            return
        fi
        if curl -q --fail --location --http1.1 --connect-timeout 20 --speed-time 45 --speed-limit 32768 \
            --continue-at - --output "$target.part" "$url" && weight_ready "$target.part" "$bytes"; then
            mv -f "$target.part" "$target"
            return
        fi
        sleep "$attempt"
    done
    die "incomplete download: $target.part. Run setup again to resume."
}

download_checkpoints() {
    local option file url bytes rev repo path dir args
    while IFS='|' read -r option file url bytes rev; do
        [[ "$url" == hf:* ]] || continue
        if weight_path "$file" "$rev" "$bytes" >/dev/null; then continue; fi
        need hf
        IFS=: read -r _ repo path <<< "$url"
        dir="$MODELS/.cache/$rev"
        # hf can reuse a truncated file when its local metadata still matches.
        args=(download "$repo" "$path" --revision "$rev" --local-dir "$dir")
        if [[ -f "$dir/$path" ]] && ! weight_ready "$dir/$path" "$bytes"; then
            args+=(--force-download)
        fi
        if ! hf "${args[@]}"; then
            log "Check https://huggingface.co/$repo for access and run 'hf auth login' with the same account."
            return 1
        fi
        if ! weight_ready "$dir/$path" "$bytes"; then
            log "Incomplete $dir/$path (expected $bytes bytes)."
            return 1
        fi
        # The launcher uses flat filenames, including a unique name for FLUX's model.safetensors.
        mv "$dir/$path" "$dir/$file" || return 1
    done < <(preset_weights "$1")
}

# Use a fresh shell per preset so a failed transfer, build or adapter setup
# keeps its nonzero exit status without interrupting unrelated downloads.
cmd_download() {
    local variants=("$@") preset ready=() failed=()
    if [[ $# == 0 ]]; then variants=("${HF_PRESETS[@]}")
    elif [[ $# == 1 && "$1" == all ]]; then variants=("${STANDARD_PRESETS[@]}")
    fi
    for preset in "${variants[@]}"; do
        resolve_preset "$preset" >/dev/null
    done
    for preset in "${variants[@]}"; do
        log "installing $preset"
        if "$SCRIPT" _download "$preset"; then
            ready+=("$preset")
        else
            failed+=("$preset")
        fi
    done
    if [[ ${#ready[@]} -gt 0 ]]; then log "ready: ${ready[*]}"; fi
    if [[ ${#failed[@]} -gt 0 ]]; then
        die "failed: ${failed[*]}. Retry with '$0 download ${failed[*]}'."
    fi
    log "Run '$0 serve' for installed standard models. MiniMax requires explicit selection and authorization."
}

cmd_setup() (
    local mode="$1"
    shift
    local variants=("$@") preset option file url bytes rev binary built=' ' lock runtime
    [[ $# -gt 0 ]] || variants=("${OLD_PRESETS[@]}")
    # Manual setup validates every supplied checkpoint before starting a build.
    for preset in "${variants[@]}"; do
        preset="$(resolve_preset "$preset")"
        confirm_minimax "$preset"
        [[ "$mode" == setup ]] || continue
        while IFS='|' read -r option file url bytes rev; do
            if [[ "$url" == hf:* ]] && ! weight_path "$file" "$rev" "$bytes" >/dev/null; then
                die "place the authorized $file ($bytes bytes) in $MODELS or run '$0 download $preset'. See docs/local-image-server.md."
            fi
        done < <(preset_weights "$preset")
    done
    mkdir -p "$SD_HOME" "$MODELS"
    lock="$SD_HOME/.setup-lock"
    mkdir "$lock" || die "another setup is using $SD_HOME"
    trap 'rmdir "$lock"' EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
    install_llama_swap
    for preset in "${variants[@]}"; do
        preset="$(resolve_preset "$preset")"
        if [[ "$mode" == _download ]]; then
            if [[ "${REBUILD:-0}" != 1 ]] && preset_ready "$preset"; then continue; fi
            download_checkpoints "$preset"
        fi
        runtime="$(ideogram_runtime "$preset")"
        if [[ "$preset" == ideogram-bf16 || "$preset" == ideogram-nf4 ]]; then
            "$SCRIPT_DIR/ideogram-local/setup.sh" --cache-dir "$IDEOGRAM_CACHE" --runtime "$runtime"
            continue
        fi
        rev="$(runtime_revision "$preset")"
        if binary="$(get_binary "$preset")" && [[ "${REBUILD:-0}" != 1 ]]; then
            log "have $binary"
        elif [[ "$built" != *" $rev "* ]]; then
            build_sd_server "$rev"
            built+="$rev "
        fi
        while IFS='|' read -r option file url bytes rev; do
            download_weight "$file" "$url" "$bytes" "$rev"
        done < <(preset_weights "$preset")
        if [[ -n "$runtime" ]]; then
            "$SCRIPT_DIR/ideogram-local/setup.sh" --cache-dir "$IDEOGRAM_CACHE" --runtime "$runtime"
        fi
    done
    if [[ "$mode" == setup ]]; then
        log "ready. Run '$0 serve' for standard models, then '$0 test <model-id>' in another terminal."
        if [[ " ${variants[*]} " == *' minimax-h3-image '* ]]; then
            log "To serve MiniMax, explicitly include minimax-h3-image and confirm authorization again."
        fi
    fi
)

# Share the launcher's exact filenames and revisions with the terminal picker.
model_catalog() {
    local preset state
    for preset in "${ALL_PRESETS[@]}"; do
        state=missing
        if [[ -x "$LLAMA_SWAP" ]] && preset_ready "$preset"; then state=ready; fi
        printf '%s %s\n' "$preset" "$state"
        preset_weights "$preset"
    done
}

# The launcher guard enforces origins before forwarding to either server protocol.
run_loopback() {
    need python3
    log "local image server on http://$HOST:$PORT (Ctrl-C to stop)"
    log "AURA Settings → Local Server → http://$HOST:$PORT → Save → Test connection"
    exec python3 "$LOOPBACK" serve --host "$HOST" --port "$PORT" --origins "$ORIGINS" "$@"
}

cmd_start() {
    local preset args=() arg vae
    preset="$(resolve_preset "${1:-turbo}")"
    confirm_minimax "$preset"
    check_variant "$preset"
    case "$preset" in
        ideogram-4.6-dev) run_loopback -- "$SCRIPT" _ideogram_native '{port}' ;;
        ideogram-bf16|ideogram-nf4)
            run_loopback -- "$IDEOGRAM_PYTHON" -B "$IDEOGRAM_SERVER" --runtime "$preset" --port '{port}' \
                --cache-dir "$IDEOGRAM_CACHE" --origins "$ORIGINS" ;;
    esac
    vae="$(single_frame_vae "$preset")"
    while IFS= read -r arg; do args+=("$arg"); done < <(preset_args "$preset" "$vae")
    run_loopback --model "$(model_id "$preset")" --metadata "$(preset_metadata "$preset" "$vae")" -- \
        "$(get_binary "$preset")" "${args[@]}" --listen-ip 127.0.0.1 --listen-port '{port}'
}

# llama-swap parses cmd arguments as shell words but does not invoke a shell.
quote_arg() { printf " '%s'" "${1//\'/\'\\\'\'}"; }

cmd_serve() {
    [[ -x "$LLAMA_SWAP" ]] || die "llama-swap is missing. Run '$0 setup'."
    need python3
    local variants=() ids=' ' variant id arg config start_port vae requested=("$@")
    if [[ $# -eq 0 ]]; then
        for variant in "$(select_qwen)" klein "${NEW_PRESETS[@]}"; do
            if preset_ready "$variant"; then variants+=("$variant"); fi
        done
        if [[ " ${variants[*]:-} " != *' ideogram-4.6-dev '* ]]; then
            for variant in "${IDEOGRAM_ALTERNATES[@]}"; do
                if preset_ready "$variant"; then variants+=("$variant"); break; fi
            done
        fi
    else
        for variant in "${requested[@]}"; do
            variant="$(resolve_preset "$variant")"
            confirm_minimax "$variant"
            check_variant "$variant"
            variants+=("$variant")
        done
    fi
    [[ ${#variants[@]} -gt 0 ]] || die "no installed routes. Run '$0 setup <preset>'."
    for variant in "${variants[@]}"; do
        id="$(model_id "$variant")"
        [[ "$ids" != *" $id "* ]] || die "choose one checkpoint for the $id route"
        ids+="$id "
    done
    start_port="$(python3 -B "$LOOPBACK" ports --count "${#variants[@]}" --avoid "$PORT")"
    config="$(mktemp "$SD_HOME/.llama-swap.XXXXXX")"
    {
        echo 'healthCheckTimeout: 300'
        printf 'startPort: %s\n' "$start_port"
        echo 'models:'
        for variant in "${variants[@]}"; do
            vae="$(single_frame_vae "$variant")"
            printf '  "%s":\n    cmd: >-\n     ' "$(model_id "$variant")"
            case "$variant" in
                ideogram-4.6-dev)
                    quote_arg "$SCRIPT"; quote_arg _ideogram_native; quote_arg '${PORT}' ;;
                ideogram-bf16|ideogram-nf4)
                    for arg in "$IDEOGRAM_PYTHON" -B "$IDEOGRAM_SERVER" --runtime "$variant" --port '${PORT}' \
                            --cache-dir "$IDEOGRAM_CACHE" --origins "$ORIGINS"; do quote_arg "$arg"; done ;;
                *)
                    quote_arg "$(get_binary "$variant")"
                    while IFS= read -r arg; do quote_arg "$arg"; done < <(preset_args "$variant" "$vae")
                    printf ' --listen-ip 127.0.0.1 --listen-port ${PORT}' ;;
            esac
            printf '\n    proxy: "http://127.0.0.1:${PORT}"\n'
            if [[ "$(model_id "$variant")" == ideogram-4.6-dev ]]; then echo '    checkEndpoint: /health'
            else echo '    checkEndpoint: /v1/models'; fi
            echo '    metadata:'
            printf '      aura_model: %s\n' "$(preset_metadata "$variant" "$vae")"
        done
    } > "$config"
    mv -f "$config" "$SD_HOME/llama-swap.$PORT.yaml"
    config="$SD_HOME/llama-swap.$PORT.yaml"
    log "serving:${ids% } ($config)"
    run_loopback -- "$LLAMA_SWAP" --config "$config" --listen '127.0.0.1:{port}'
}

cmd_ideogram_native() {
    local private_port key_dir sd_pid='' adapter_pid='' arg args=()
    check_variant ideogram-4.6-dev
    key_dir="$(mktemp -d)"
    trap '[[ -z "$adapter_pid" ]] || kill "$adapter_pid" 2>/dev/null || true; [[ -z "$sd_pid" ]] || kill "$sd_pid" 2>/dev/null || true; rm -f "$key_dir/key"; rmdir "$key_dir"' EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
    private_port="$(python3 - "$key_dir/key" <<'PY'
import os, secrets, socket, sys
with os.fdopen(os.open(sys.argv[1], os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as key:
    key.write(secrets.token_urlsafe(32) + '\n')
with socket.socket() as sock:
    sock.bind(('127.0.0.1', 0))
    print(sock.getsockname()[1])
PY
)"
    while IFS= read -r arg; do args+=("$arg"); done < <(preset_args ideogram-4.6-dev)
    "$(get_binary ideogram-4.6-dev)" "${args[@]}" --listen-ip 127.0.0.1 --listen-port "$private_port" --api-key-file "$key_dir/key" &
    sd_pid=$!
    "$IDEOGRAM_PYTHON" "$IDEOGRAM_SERVER" --runtime ideogram-native --port "$1" --origins "$ORIGINS" \
        --cache-dir "$IDEOGRAM_CACHE" --native-url "http://127.0.0.1:$private_port" --native-key-file "$key_dir/key" \
        --native-revision "$(revision ideogram-4.6-dev)" --native-weights-id "$(weight_revision ideogram-4.6-dev)" &
    adapter_pid=$!
    wait "$adapter_pid"
}

[[ "$(revision turbo)" =~ ^[0-9a-f]{40}$ && "$(revision moss-image-sft)" =~ ^[0-9a-f]{40}$ ]] || die "use a full commit SHA for SD_CPP_REF or SD_CPP_NEW_REF"
case "${QWEN_VARIANT:-}" in ''|qwen|turbo) ;; *) die 'QWEN_VARIANT must be qwen or turbo' ;; esac
case "${1:-}" in
    setup|_download) cmd_setup "$@" ;;
    download) shift; cmd_download "$@" ;;
    manage) need python3; exec python3 -B "$SCRIPT_DIR/local-image-models.py" "$SCRIPT" "$SD_HOME" ;;
    _catalog) model_catalog ;;
    serve) shift; cmd_serve "$@" ;;
    start) cmd_start "${2:-}" ;;
    test)
        preset="$(resolve_preset "${2:-turbo}")"
        confirm_minimax "$preset"
        need python3
        exec python3 "$LOOPBACK" test --host "$HOST" --port "$PORT" --origins "$ORIGINS" --model "$(model_id "$preset")" ;;
    _ideogram_native) cmd_ideogram_native "$2" ;;
    -h|--help|help) sed -n '2,/^set -/ { /^#/p; }' "$0" ;;
    *) sed -n '2,/^set -/ { /^#/p; }' "$0"; exit 1 ;;
esac
