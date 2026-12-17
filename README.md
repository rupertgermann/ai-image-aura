# AURA AI

AURA AI is a local-first browser studio for generating images, editing layers and revisiting earlier versions. Use OpenAI, Google or a [local image server](docs/local-image-server.md). Pair a local generator with a [local vision model](#local-autopilot) to run Autopilot without a hosted API key.

[Project website](https://rupertgermann.github.io/ai-image-aura/) · [Latest release](https://github.com/rupertgermann/ai-image-aura/releases/latest) · [Getting started](#getting-started) · [Model comparison](#supported-models) · [Documentation](#documentation)

This guide follows `main`. See the [v0.4.0 release notes](https://github.com/rupertgermann/ai-image-aura/releases/tag/v0.4.0) and [local model test results](docs/local-image-server.md#real-weight-verification).

## Screens

| Generate with Ideogram 4.6 dev | Edit text, shapes and SVG layers |
| --- | --- |
| ![Generate with the prompt, steps, dimensions and seed for a red ceramic teapot](docs/screens/Generate.jpg) | ![Editor with the Moss text layer selected above an SVG star, an ellipse and a robot tending a bonsai](docs/screens/Editor.jpg) |
| **Select favorites and export a ZIP** | **Inspect a saved result** |
| ![Archive grid with two images selected for download](docs/screens/Archive.jpg) | ![Ideogram details with actual resolution, seed, steps, sampler and runtime](docs/screens/Detail.jpg) |

## Current state and features

- [Generate](#generate) one to four images, use references, or let Autopilot evaluate and refine a prompt. Inspect the settings and cost of each result.
- [Edit](#editor) raster images, text, shapes and SVGs together. Paint a mask for a targeted AI edit or separate a flat image into editable layers.
- [Archive](#archive) images with their references and editable layers. Search, favorite, export, replay a step or branch from an earlier version.
- [Configure providers](#settings), check local model capabilities, switch themes and enable background completion notifications.

AURA runs as a static browser app without an AURA account. API keys, drafts, saved images and creative history live in this browser. The browser sends prompts and image inputs to the selected image provider. Autopilot also shares the goal and images with the selected reasoning provider. FLUX 3 uses local vision for prompt expansion.

### Supported models

AURA supports **11 generators and one Editor-only model**. The reference column counts images in Generate. For local AI transforms, the target and any composition context also count toward the input limit. Steps are the recommended local presets.

| Model and AURA ID | Output | References | Steps | Features |
| --- | --- | --- | --- | --- |
| GPT Image 2.6 Flare <br>`gpt-image-2.6-flare` | Auto or 3 sizes | No app cap | — | OpenAI default, streaming previews, transparency, edits and masks |
| GPT Image 2.6 Sunburst <br>`gpt-image-2.6-sunburst` | Auto or 3 sizes | No app cap | — | OpenAI streaming previews, transparency, edits and masks |
| Nano Banana Pro <br>`nano-banana-pro` | 1K, 2K, 4K | 14 | — | Google Gemini, 10 aspect ratios and edits |
| Qwen Image 2.1 <br>`qwen-image-2.1` | 768, 1K, 2K | 10 | 4 Turbo, 20 Base | Optional transparency, edits and masks |
| FLUX.2 klein 4B <br>`flux-2-klein-4b` | 1K, 2K | 4 | 4 | Edits and masks |
| Z-Image-Turbo <br>`z-image-turbo` | 1K | 0 | 8 | Text to image |
| Krea 2 Turbo <br>`krea-2-turbo` | 1K | 0 | 8 | Text to image |
| MOSS-Image-SFT <br>`moss-image-sft` | 1K, custom layout dimensions | 0 | 20 | Plain text or [Layout JSON](docs/local-image-server.md#moss-layout-json) |
| FLUX 3 Image Klein <br>`flux-3-image-klein` | 1K, 2K | 10 | 16 | Local prompt expansion, [bounding boxes](docs/local-image-server.md#flux-3-bounding-boxes), ordered edits and runtime-dependent masks |
| MiniMax-H3-Image ([opt-in](#minimax-h3-image-opt-in)) <br>`minimax-h3-image` | 1K | 4 | 6 fixed | Ordered reference edits |
| Ideogram 4.6 dev <br>`ideogram-4.6-dev` | Custom dimensions | Token budget | 12 | Screened generation, edits and [runtime-specific controls](docs/local-image-server.md#ideogram-captions-and-edits) |
| Qwen-Image-Layered <br>`qwen-image-layered` | 2–8 RGBA layers | Editor only | 6 | Decompose a visible composition or one visible raster layer |

OpenAI and Google require your own keys. Nano Banana Pro uses Google's `gemini-3-pro-image-preview`. The [local server](docs/local-image-server.md#choose-a-preset) supports eight standard models and an optional MiniMax route for authorized users. Availability depends on installed weights, runtime and operation. Check [local mask support](#local-painted-masks) before painting.

#### Autopilot reasoning models

| Reasoning model | AURA ID | Connection |
| --- | --- | --- |
| GPT-6.2 Sol | `gpt-6.2-sol` | OpenAI |
| Gemini 2.5 Flash | `gemini-2.5-flash` | Google |
| Local vision model | `local-vision` | Your configured model ID on Ollama, LM Studio or a compatible server |

Hosted generators, Qwen Image 2.1 and FLUX.2 klein 4B can pair with any of these reasoning models. The other six local generators use **Local vision model** for Autopilot. Hosted reasoning can incur charges even when the image model runs locally.

## Tech Stack

- React 19
- TypeScript
- Vite 7
- SQLocal for browser-local SQLite metadata
- `idb-keyval` for binary and transient IndexedDB storage
- JSZip for archive export bundles
- Konva and React Konva for the layered editor canvas
- Lucide React for iconography
- Vitest for module and workflow tests

## Runtime Requirements

- Node.js `26.0.0+`
- npm `10+`

## Getting Started

```bash
npm install
npm run dev
```

Open the app in your browser and configure the provider for your chosen [model](#supported-models) in **Settings**.

### Local image server (Qwen Image 2.1 + FLUX.2 klein 4B)

Run these commands from the AURA checkout on the machine that will host the models. You need Bash, Git, CMake, a C++ toolchain, curl and Python 3.9 or later. On macOS, install the Xcode command line tools with `xcode-select --install` if needed. The launcher uses Metal on macOS and stores models and builds under `~/sd-cpp`. To change that location, export the same `SD_HOME` in every terminal.

```bash
scripts/local-image-server.sh setup
scripts/local-image-server.sh serve
```

In **Settings → Local server**, enter `http://127.0.0.1:1234`, save and select **Test connection**. The default setup installs Qwen Image 2.1 base and Turbo under one model ID, plus FLUX.2 klein 4B. Seeing two entries is expected. Set `SD_PORT` if another application uses port 1234. Set `SD_ORIGINS` to AURA’s browser origin if it differs from the defaults. [Ports, hardware and troubleshooting](docs/local-image-server.md)

### Download more local image models

Run these commands in a terminal from the AURA checkout on the server. **For a fresh installation**, follow steps 1–3 once, then use `scripts/local-image-server.sh download all`. This includes the default setup above. **To change an existing installation**, stop the launcher with Ctrl+C and run `scripts/local-image-server.sh manage`.

**1. Choose your models and check access.** The eight standard models need about 90 GB of model weights at the default quantizations, plus space for builds, Python packages and Ideogram screening models. Shared files count once. For individual sizes and hardware details see the [preset table](docs/local-image-server.md#choose-a-preset).

Qwen Image 2.1, FLUX.2 klein, Z-Image-Turbo, MOSS-Image-SFT and Qwen-Image-Layered work without a Hugging Face account. For just these five, skip steps 2–3 and use the picker or run `scripts/local-image-server.sh download qwen turbo klein z-image-turbo moss-image-sft qwen-image-layered`.

For the three additional models below, review each model’s terms. Sign in to Hugging Face in your browser and request access on the linked FLUX and Ideogram pages if prompted.

| Preset | Model and access |
| --- | --- |
| `krea-2-turbo` | [Krea 2 Turbo](https://huggingface.co/krea/Krea-2-Turbo) · [Q4 GGUF](https://huggingface.co/realrebelai/KREA-2_GGUFs/tree/9721c3ec932c43dff6dbb5793a816d9ad105277f/TURBO) |
| `flux-3-image-klein` | [FLUX 3 Image Klein](https://huggingface.co/black-forest-labs/flux-3-image-klein) · account approval required |
| `ideogram-4.6-dev` | [Ideogram 4.6 Dev Comfy](https://huggingface.co/ideogram-ai/Ideogram-4.6-dev-Comfy) · account approval required, native runtime with local screening |

**2. Install the Hugging Face CLI and sign in.** On macOS with Homebrew, run the commands below. On other platforms, install the [Hugging Face CLI](https://huggingface.co/docs/huggingface_hub/guides/cli), CMake and Python 3.12 for Ideogram, then run the two `hf auth` commands.

```bash
brew install hf cmake python@3.12
hf auth login
hf auth whoami
```

Check that the reported account matches the one granted access in your browser. If the CLI prompts for a [token](https://huggingface.co/settings/tokens), use one with read access to the selected models. Keep it in the CLI credential store. AURA only needs the server URL.

**3. Check access before transferring large files.** Run the checks for the gated models you selected. If you see `Access denied`, confirm access on the model page and check the account and token permissions from step 2.

```bash
hf download black-forest-labs/flux-3-image-klein model.safetensors \
  --revision 3b767ff9b5261d71645e2ec49d87d298d955238d --dry-run
hf download ideogram-ai/Ideogram-4.6-dev-Comfy diffusion_models/ideogram_4.6_int8_convrot.safetensors \
  --revision d93b2476272e07ca999f8931ed950b7d8691c2ac --dry-run
```

**4. Install the standard set or pick models.** Wait for any other setup using the same `SD_HOME` to finish. Run the following command for all eight standard model IDs. It skips MiniMax, even if its files are already installed.

```bash
scripts/local-image-server.sh download all
```

This installs both Qwen Image 2.1 checkpoints and the native Ideogram runtime. Qwen Image 2.1 Base and Turbo share one ID. Qwen-Image-Layered has its own ID. By default the server prefers Turbo. AURA waits for Ideogram and its local screening models to load before submitting a request. The [real-image tests](docs/local-image-server.md#real-weight-verification) cover native INT8 on Metal. Testing the [BF16 and NF4 alternatives](docs/local-image-server.md#install-a-screened-ideogram-runtime) is deferred.

For an interactive checklist, stop the running server first and run:

```bash
scripts/local-image-server.sh manage
```

| Key | Action |
| --- | --- |
| ↑ / ↓ or `k` / `j` | Move between models |
| Space | Tick a model to install it or untick an installed model to remove it |
| `a` / `n` | Select or clear the standard presets. Only Space changes MiniMax |
| Enter | Review downloads and exact files to delete. Type `y` to apply |
| Esc / `q` | Cancel without changes |

The picker requires an interactive terminal and Python with `curses`. It recognizes files from previous installations. A checked row marked `+ repair` has a checkpoint but lacks a companion file or working runtime. Leave it selected and confirm to finish setup. Read the removal list carefully. Confirming permanently deletes the listed weights, including matching files directly under `~/sd-cpp/models` and files from the original download script. External symlink targets, files shared with retained presets, server builds, LoRAs and Ideogram’s Python and screening caches stay in place. If any requested installation fails, the picker skips all removals.

For scripted installs, append preset names to `download`, for example `scripts/local-image-server.sh download flux-3-image-klein krea-2-turbo`. Without arguments, `download` installs just the three models in the table. The launcher checks file sizes, reuses complete weights and installs the required server builds and companion files. If one preset fails, it tries the others, reports the successes and exits with a retry command for the failures. Resolve the cause and run that command. [Manual installation and model requirements](docs/local-image-server.md#choose-a-preset)

**5. Restart and verify.** Stop the previous launcher with Ctrl+C, then start it without preset names to expose installed standard models. This removes any previously advertised MiniMax route from the new launcher configuration and keeps existing files.

```bash
scripts/local-image-server.sh serve
```

On Metal, the launcher creates faster [single-frame VAEs](docs/local-image-server.md#single-frame-vaes-on-metal) for Krea 2 Turbo and Qwen Image Layered on first use. It keeps both originals. To replay a run made with the original weights, use `SINGLE_FRAME_VAE=0 scripts/local-image-server.sh serve`.

In a second terminal, check the model IDs. Adjust the port if you changed `SD_PORT`.

```bash
curl -fsS http://127.0.0.1:1234/v1/models | python3 -c 'import json, sys; print(*(m["id"] for m in json.load(sys.stdin)["data"]), sep="\n")'
```

In **Settings → Local server**, select **Test connection**, then **Check model capabilities**. With all standard models installed, the server lists eight model IDs. For decomposition, open **Editor → Qwen-Image-Layered** and select **Decompose into layers**.

In **Generate** and **Editor → AI transform**, set **Steps** to a whole number from 1 to 100 or click **Recommended** to apply the model preset. Clear the field to use the server default. Higher values take longer and may reduce quality on Turbo models. Qwen-Image-Layered has its own Steps field. MiniMax-H3-Image uses a fixed six-step schedule. If native Ideogram still shows a fixed 12 steps after updating AURA, restart the local image server to load the updated adapter.

### MiniMax-H3-Image opt-in

MiniMax is off by default. AURA’s MIT license covers its code. The [MiniMax Community License](https://huggingface.co/MiniMaxAI/MiniMax-H3-Image/blob/main/LICENSE) excludes the EU, UK, South Korea and US, including use and display of outputs. In Germany, obtain [written authorization from MiniMax](https://platform.minimax.io/console/license) covering your intended use before downloading, running or publishing results. Confirmation in AURA grants no rights.

Authorized users can [install and start MiniMax explicitly](docs/local-image-server.md#minimax-h3-image-opt-in). The three weights add about 49 GB. Each launcher command requires separate confirmation. In **Settings → Local server**, select **Test connection**, review the terms and check the authorization box for this server and tab. Uncheck it to revoke access. For normal use, leave MiniMax disabled.

### Qwen Image 2.1 local server

Run `scripts/local-image-server.sh setup turbo`, then `scripts/local-image-server.sh start turbo`. Run `scripts/local-image-server.sh test qwen-image-2.1` in a second terminal. Use `qwen` in place of `turbo` to install and start the base checkpoint.

Build `sd-server` at revision `88411ef`, then download the three model components below. [Pinned server build](https://github.com/leejet/stable-diffusion.cpp/tree/88411ef1e0688ff2df1010aeeb5d92b2d8cea2be/examples/server)

1. A Qwen Image 2.1 diffusion GGUF, such as [`qwen_image_2.1-Q4_K.gguf`](https://huggingface.co/leejet/Qwen-Image-2.1-GGUF/tree/main).
2. The matching [`qwen_image_2.1_vae_bf16.safetensors`](https://huggingface.co/Comfy-Org/Qwen-Image-2.1/tree/main/vae). Earlier Qwen Image and Wan VAEs are not interchangeable with it.
3. A [Qwen3-VL-8B-Instruct text encoder GGUF](https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/tree/main), such as `Qwen3VL-8B-Instruct-Q4_K_M.gguf`, and `mmproj-Qwen3VL-8B-Instruct-F16.gguf` from the same repository. The mmproj vision weights are required for every request containing images, including Generate references and Editor AI transforms.

From the stable-diffusion.cpp repository root, adjust the paths and launch the server (the binary path may differ on Windows):

```bash
./build/bin/sd-server \
  --diffusion-model /path/to/qwen_image_2.1-Q4_K.gguf \
  --vae /path/to/qwen_image_2.1_vae_bf16.safetensors \
  --llm /path/to/Qwen3VL-8B-Instruct-Q4_K_M.gguf \
  --llm_vision /path/to/mmproj-Qwen3VL-8B-Instruct-F16.gguf \
  --cfg-scale 6.0 --sampling-method euler \
  --diffusion-fa --offload-to-cpu -v
```

The Qwen Image 2.1 guide recommends CFG scale 6, Euler sampling, verbose logging, and CPU offloading. Enter `http://127.0.0.1:1234` in **Settings → Local server**, save it, and select **Test connection**. AURA sends requests directly to the OpenAI-compatible images API without an API key. [Pinned Qwen Image 2.1 guide](https://github.com/leejet/stable-diffusion.cpp/blob/88411ef1e0688ff2df1010aeeb5d92b2d8cea2be/docs/qwen_image_2.1.md)

If `sd-server` runs behind [llama-swap](https://github.com/mostlygeek/llama-swap/blob/main/docs/configuration.md), enter the llama-swap URL instead and name the model `qwen-image-2.1` in its config, or add that exact alias. AURA sends `qwen-image-2.1` as the model ID for Qwen image requests.

### Local painted masks

In the Editor, choose **Qwen Image 2.1** or **FLUX.2 klein 4B**, open **Mask**, and paint the area you want to edit.

FLUX 3 Image Klein also offers **Mask** when the active server explicitly reports `transformMask` support for that model. Check **Settings → Local server → Check model capabilities** before planning a masked edit.

For Qwen Image 2.1 and FLUX.2, use the `sd-server` revision pinned by `scripts/local-image-server.sh` (`88411ef`), with the Qwen Image 2.1 Turbo or FLUX.2 klein 4B model setup from that script. The server must report `init_image` and `mask_image` in `/sdcpp/v1/capabilities` and accept a multipart `mask` at `/v1/images/edits`. For both models on one URL, use the script's `serve` command with llama-swap v256. It routes model IDs `qwen-image-2.1` and `flux-2-klein-4b` and forwards the capabilities check through `/upstream/<model>/sdcpp/v1/capabilities`.

### Local Autopilot

1. Save your loopback image server URL in **Settings → Local server**. Run `scripts/local-image-server.sh setup z-image-turbo`, then `SD_PORT=1257 scripts/local-image-server.sh serve z-image-turbo` to try a text-only model. Use `http://127.0.0.1:1257` in Settings.
2. Start Ollama at `http://127.0.0.1:11434` or LM Studio at `http://127.0.0.1:1234`, using different ports for the two servers. Use a downloaded vision model and a loopback reasoning server that accepts requests without an API token. For Ollama, set `OLLAMA_NO_CLOUD=1` and add the AURA origin to `OLLAMA_ORIGINS` if needed. For LM Studio, enable CORS and use a locally loaded model. [Ollama setup](https://docs.ollama.com/faq) · [LM Studio server settings](https://lmstudio.ai/docs/developer/core/server/settings)
3. In **Settings → Local reasoning (Ollama or LM Studio)**, enter the server URL and select **Test connection**. AURA filters the list to vision models when the server reports model capabilities. Select a model or enter its exact ID manually, then save.
4. In **Generate → Autopilot**, select a local image model. Choose **Local vision model** if the reasoning picker offers more than one option. Enter your prompt and run Autopilot. Use **Create starting prompt** if you want the local model to draft the first prompt.

The local vision model handles prompt creation, image evaluation, and refinement over `POST /v1/chat/completions`. With both local models selected, the browser sends prompts, references, and results only to the loopback servers and the run needs no hosted key. AURA surfaces local failures in Generate without switching providers. [Ollama Chat Completions](https://docs.ollama.com/api/openai-compatibility) · [LM Studio Chat Completions](https://lmstudio.ai/docs/developer/openai-compat/chat-completions)

## Available scripts

- `npm run dev`
  Starts the Vite development server.

- `npm run dev -- --port 5175`
  Starts the Vite development server on a custom port.

- `npm run test`
  Runs the Vitest suite in non-watch mode.

- `npm run typecheck`
  Runs the TypeScript project build in type-check mode.

- `npm run build`
  Type-checks the app and creates a production build.

- `npm run lint`
  Runs ESLint across the repository.

- `npm run audit`
  Runs `npm audit` against the current lockfile.

- `npm run audit:fix`
  Applies lockfile-only audit remediations for transitive vulnerabilities.

- `npm run test:e2e`
  Runs the Playwright browser E2E suite. See [Browser E2E test](#browser-e2e-test).

- `npm run preview`
  Serves the production build locally with Vite preview.

- `npm run preview -- --port 4174`
  Serves the production build on a custom preview port.

## Application Overview

### Generate

In **Single Shot**, choose an [image model](#supported-models), enter a prompt or start from an example, and select one to four results. For natural-language prompts, add style, lighting and palette modifiers. Attach references by file picker, drop or paste. Open a preview to step through the inputs. AURA saves the ordered inputs used for each run, even if you later change the selection.

#### Choose the output

- **Flare and Sunburst** offer Low, Medium (default), High, Extra high, Max and Auto quality. Choose Auto, 1024 × 1024, 1536 × 1024 or 1024 × 1536 and an Auto, Opaque or Transparent background. A single image can stream previews while it renders.
- **Nano Banana Pro** offers 1:1, 2:3, 3:2, 3:4, 4:3, 4:5, 5:4, 9:16, 16:9 and 21:9.
- **Local generators** offer 1:1, 4:3, 3:4, 3:2, 2:3, 16:9 and 9:16, for ordinary text prompts. Ideogram and MOSS Layout JSON take pixel dimensions instead. Qwen defaults to 768. Its Transparent option requests RGBA while preserving your original prompt. PNGs retain any alpha channel returned.
- **Local controls** include sampling steps, MOSS layouts, FLUX 3 bounding boxes and Ideogram captions, seed and adapters. [See the controls and examples](docs/local-image-server.md#local-model-controls). Configure local vision for ordinary FLUX 3 prompts even in Single Shot.

#### Work with results

Save, download or **Use as Reference** on a successful slot. Reusing an image preserves its lineage. **Save all** keeps successful saves if another slot fails. AURA asks before clearing or replacing unsaved results. If an entire request fails, a previous usable batch stays available. For a stalled native job, **Stop generation** stops waiting in AURA. The server may continue processing.

The **Actual parameters** panel shows reported or measured values. Archive displays output dimensions even when the requested size was Auto. Depending on the provider, look for elapsed time, rewritten prompt, seed, steps, guidance, sampler, scheduler and runtime. Cost details separate image and reasoning calls and flag partial or unavailable totals.

#### Refine with Autopilot

1. Choose a compatible [reasoning model](#autopilot-reasoning-models) and set a goal. Enter the initial prompt or select **Create starting prompt**. Use natural language for Autopilot. MOSS Layout JSON and Ideogram Verbatim JSON are Single Shot options in Generate.
2. Choose 1–8 iterations (default 2, including the first image) and a satisfaction threshold from 50 to 100. Review the models and call budget before confirming.
3. Watch one image at a time. The evaluator scores each candidate against the goal, including spelling and legibility. Refinement starts from the best prompt and feedback, reusing the settings and references. Stop after the current iteration or let AURA finish at the threshold or limit. The best-scoring image remains the primary result.

#### Reopen older runs

Flare is the default image model. Flare and Sunburst share quality, size, background, batch, streaming-preview, and transform-mask controls. Archive images and lineage keep their original model labels. When you reopen a draft or replay a step from GPT Image 2.5, AURA selects the current version of the same variant and restores the compatible controls. GPT Image 2 uses the current Flare for replay. Saved `gpt-5.4` and `gpt-6-sol` reasoning preferences fall back to GPT-6.2 Sol.

### Archive

Search by prompt or filter favorites. Both filters persist across reloads. Select individual cards or all filtered results for ZIP export or confirmed deletion. The grid loads flattened previews on demand. Opening an image loads its references and editable layers.

Open a card to copy the prompt, inspect references, settings, actual parameters and costs, or move between images with the arrow keys. The lineage timeline shows saved ancestors and available Autopilot iterations with goal, score and feedback.

- **Create Similar** copies the prompt, model, controls, styles and references into Generate.
- **Replay** restores a generation or Autopilot step in Generate, or an edit in Editor. Local steps can retain the effective caption, seed, ordered inputs and runtime and weight revisions. Generate checks for unsaved results and required inputs before replacing a session. Editor can open a step with a missing target or mask. To proceed, select **Use current target** or [resolve the mask](#ai-transforms-and-decomposition) as applicable.
- **Fork** branches future saves from the selected step. Earlier versions remain in the timeline.

A ZIP includes flattened images, references, layer assets and manifests. Raster-only exports use format v1. Exports containing text, shapes or SVGs use v2 with editable text and shape properties and original SVG assets. The [archive transfer service](src/archive/ArchiveTransfer.ts) validates imported bundles and reports missing assets or broken parent links. [Metadata recovery](docs/wiki/archive-replay-audit.md) can reconnect manifests with files still in browser storage.

### Editor

Open an archive image to anchor the canvas with a locked base layer. Add artwork above it or upload references separately to guide an AI edit.

| Layer | What you can edit |
| --- | --- |
| Raster | Add an image file, keep an AI result or move a decomposed layer independently. |
| Text | Change the wording, size, color and font family (sans-serif, serif or monospace). |
| Shape | Choose a rectangle or ellipse, adjust dimensions, use a solid or transparent fill and set stroke color and width. |
| SVG | Use **Add image layer** to import static vector artwork. Scripts, animations and external resources are unsupported. |

#### Arrange and adjust layers

Select multiple layers to move them together. Use the layer panel to reorder, rename, duplicate, lock, hide or delete layers. The base stays anchored. Drag the primary layer’s handles to move, scale or rotate it. Nudge with the arrow keys by one pixel, or hold Shift for ten pixels.

Change opacity and choose Normal, Multiply, Screen, Overlay, Darken, Lighten, Soft Light or Difference blending. Use **Effect target** to apply brightness, contrast, saturation and filters (Normal, B&W, Sepia or Soft) to a single layer or the composition. Layer effects apply before blending. Composition effects apply afterward.

#### AI transforms and decomposition

- **AI transform** can inherit the source model or use a different model. Select visible non-base layers to edit them or clear the selection to edit the visible composition. Attach optional references by upload, drop or paste. AURA sends the target first, then any composition context and ordered references. The result appears on a new layer above the target.
- **Mask** offers a brush, eraser and adjustable brush size on supported models. Switch the composition's Soft filter to Normal first. AURA clips masked results to the painted area so unpainted pixels stay intact. See [local mask support](#local-painted-masks). **Load in Editor** restores the prompt, model and saved mask. If the mask is missing, repaint it or choose **Continue without mask**.
- **Qwen-Image-Layered → Decompose into layers** sends the visible composition or one selected visible raster layer to Qwen-Image-Layered. Choose 2–8 layers and optionally set Steps. Square requests use 320 × 320 pixels. Other aspect ratios use adjusted dimensions. AURA validates the reconstruction and RGBA layers, hides the source artwork and places the new layers at the original bounds in one undoable change.

#### Save and reopen

Undo or redo changes to layers, adjustments, references and AI results. **Revert to saved image** is also undoable. AURA keeps a draft per image and reopens the last image after reload. Watch for a warning if a draft cannot be stored.

Choose **Save changes** or **Save as copy**. Overwrites keep the latest favorite. If another tab deleted the image, save a copy to keep your work. If the image was saved but draft removal failed, use **Retry cleanup**.

Layered saves retain editable content and effects alongside a flattened preview. On a base-only image, composition effects alone are baked into the saved image. A base layer with its own effects remains editable. Lineage records the save mode, transform target, context, references, mask and result layers for an AI edit.

### Settings

See the [local server panel](docs/screens/Settings.jpg).

- Local OpenAI API key storage in the browser
- Local Google Gemini API key storage in the browser
- **Test connection** lists local model IDs. **Check model capabilities** shows readiness, runtime, revisions and reported operations in a code block. Follow the [terminal instructions](#download-more-local-image-models) to install, repair or remove models.
- Local reasoning server URL and model ID storage, with a connection test that discovers available vision models
- Saved-key status feedback, masked key entry, and removal by clearing and saving the field
- Hosted requests require a saved provider key. Qwen Image 2.1 and FLUX.2 klein 4B remain selectable before discovery. Other local models appear when the server lists the requested operation and reports no readiness problem.
- A completion notifications toggle that surfaces a desktop notification when a run finishes while the app is in the background
- Notification readiness status that reflects unsupported browsers and insecure contexts

The sidebar includes a collapsible navigation rail and a light/dark mode toggle. The selected theme persists across reloads.

## Storage Model

The application is designed as a local-first web app.

- Provider API keys, the local image server URL, and the local reasoning server URL and model ID are stored in browser `localStorage`
- View state, theme, sidebar collapsed state, generation drafts, model-specific generation settings, Autopilot settings, archive search, archive favorites filter, completion notification preference, and the last editor image ID are stored in browser `localStorage`
- Current generated batch results, transferred reference payloads, and editor drafts are stored in IndexedDB via `idb-keyval`; older editor drafts migrate from `localStorage` when opened
- Archive image metadata is stored in a browser-local SQLite database via SQLocal
- Archive metadata keeps requested model controls separate from measured output dimensions and reported parameters
- Layer stack metadata is stored with archive image metadata in SQLocal
- Flattened images, reference images and per-layer raster and SVG assets are stored in IndexedDB via `idb-keyval`
- Lineage metadata, including typed Generate, Editor, Autopilot, transform-mask, and actual-parameter metadata, is stored in a browser-local SQLite database via SQLocal
- Favorite flags and API cost ledgers are stored with archive image metadata in SQLocal
- Archive ZIP bundles contain image files, reference files, layer asset files, `archive-manifest.json`, and `lineage-manifest.json`
- Archive import, export, delete, copy, and metadata recovery flows share the same archive manifest and asset ownership language

### Protecting a local archive

Use a regular browser profile for long runs. In Archive, select the images you want to keep and choose **Download as ZIP** regularly. Store these backups outside the browser. Closing a private session or clearing site data can remove all local files.

AURA checks the SQLite file and both tables before writes and every three minutes while open. It also checks database integrity at startup. A missing file, missing tables or a damaged database can trigger **Archive paused**. Save unsaved results separately, then choose **Download recovery ZIP**. This read-only download collects accessible local image, reference and layer files from IndexedDB. SVG sources use the extension `.svg.txt`. It cannot replace a full archive backup with prompts, editable layouts and history.

Leave site data intact. Try reloading after saving the files. If the warning persists, keep the affected profile for recovery and use a separate regular browser profile for new work. A suspended tab may miss checks, and no browser-side check can prevent storage eviction.

The browser app needs no AURA backend. The optional local server launcher and Ideogram adapter run separately.

## Provider Integration

The app calls provider APIs directly from the browser.

- OpenAI image generation uses `POST /v1/images/generations`
- OpenAI reference-based generation and editor transforms use `POST /v1/images/edits`
- OpenAI Autopilot reasoning uses `POST /v1/responses`
- Google image generation and editing use Gemini `generateContent`
- Google Autopilot reasoning uses Gemini `generateContent`
- Local servers expose OpenAI-compatible generation and edit endpoints. Native structured requests, supported local painted-mask edits and Qwen-Image-Layered use `/sdcpp/v1/img_gen` and poll the returned job. Settings discovers models through `/v1/models`.
- Local vision uses `POST /v1/chat/completions` for Autopilot and FLUX 3 prompt expansion.
- Local image requests send the selected model ID without an Authorization header or hosted-provider key
- Shared image-model control facts drive UI choices, default values, validation, provider request mapping, reference limits, mask capability, streaming capability, and archive metadata
- The app requests between one and four images per generation, fanning `Nano Banana Pro` batches out into isolated parallel requests
- Local image and local reasoning calls have a calculated $0.00 API cost. Hosted calls are included in the same Autopilot total
- Single-image OpenAI generations can stream partial-image previews when the model supports it
- Editor AI transforms can include a painted mask for models that support masked edits
- Image responses are consumed as base64 payloads and converted into browser-safe data URLs for preview and persistence
- Actual generation parameters contain values reported by the provider or measured by AURA. New local requests also retain available runtime and weight revisions, resolved seed, and effective caption for replay.

## Browser E2E test

```bash
npm install
npx playwright install chromium
npm run test:e2e
```

The [Chromium suite](e2e/) covers generation, session restoration, Autopilot, local model discovery and controls, Editor layers and masks, Archive transfer and recovery, lineage replay, provider failures, Settings and appearance. The save-and-reload case generates a known fixture, saves it, reloads and verifies pixels, prompt and model. The default suite mocks provider traffic and exercises SQLocal, OPFS and IndexedDB in a fresh browser context.

Live checks are opt-in. The [local model test](e2e/local-image-models.spec.ts) uses `AURA_E2E_Z_IMAGE_URL` and `AURA_E2E_LOCAL_VISION_URL`. [Live mask tests](e2e/editor-live-mask.spec.ts) use `AURA_E2E_LOCAL_BASE_URL` for local edits or `AURA_E2E_OPENAI_API_KEY_FILE` for paid OpenAI calls. Leave these variables unset for the fixture suite.

Long live tests use a fresh disk-backed Chromium profile per test, automatically removed on close. To repeat the storage check, leave both profiles idle for 665 seconds. The tests verify the original image, reference, prompt and history before and after reload without contacting a model provider.

```bash
AURA_E2E_STORAGE_IDLE=1 npm run test:e2e -- e2e/archive-storage.spec.ts --fully-parallel --workers=2
```

Playwright starts and stops its own temporary Vite instance at
`http://127.0.0.1:5183`. Port 5183 must be free: the runner refuses to reuse an
existing server or switch ports. Existing development and preview instances are
unaffected. `npm run typecheck` includes the E2E files; `npm test` collects only
`src/**/*.test.ts`.

Every test records a trace. Each run retains `trace.zip`, plus `restored-image.png` for the save-and-reload test, in the test's
subdirectory under ignored `test-results/`. The screenshot shows the reopened
archive detail after reload. Inspect the trace with
`npx playwright show-trace test-results/<test-directory>/trace.zip`.
These outputs are replaced by the next run; copy them first to retain a run.

## Privacy and Security

- The project is designed for local use in the browser
- Prompts and image inputs are sent directly to the selected provider or user-run server. Select both local models for a loopback-only Autopilot run
- Browser storage holds API keys and archive data. Export archive ZIP bundles before clearing site data or moving to another browser
- Secrets are not committed to the repository
- The repository does not ship with embedded API keys, `.env` files, or private key material
- Sensitive provider request payloads are not logged by the client helpers

If you fork this project, keep the same standard for your own commits and issues.

## Project Structure

```text
src/
  app/             App-level controller, notifications, and persisted preferences
  archive/         Archive storage, ZIP export/import helpers, and archive controllers
  autopilot/       Autopilot orchestration and reasoning-model helper modules
  components/      Reusable UI components and modals
  costs/           API cost pricing and per-image cost ledgers
  db/              SQLocal bootstrap and persistence types
  download/        Local download helpers for images and ZIP bundles
  editor/          Canvas editing, editor sessions, and save flows
  generate-session Generate draft persistence, save logic, and Autopilot glue
  hooks/           Shared React hooks for local storage and archive state
  image-models/    Image-model control facts, validation, limits, and provider request mapping
  image-workflow/  Provider request orchestration for generate and edit flows
  lineage/         Lineage storage, replay, timelines, and metadata helpers
  local-images/    Local capability discovery, prompts, requests, native jobs and saved runs
  references/      Reference image collection state and hydration helpers
  services/        IndexedDB-backed storage adapters
  utils/           Provider model constants, OpenAI helpers, and file conversion helpers
  views/           Generate, Archive, Editor, and Settings views
e2e/               Playwright browser tests and fixtures
scripts/           Local server setup, workflow verification, and benchmark scripts
docs/
  agents/          Agent workflow instructions
  screens/         App screenshots
  wiki/            Generation design and verification notes
  index.html       Project website served by GitHub Pages
  DESIGN.md
  local-image-server.md
  state-machines.md
```

## Documentation

- [Local image server](docs/local-image-server.md) covers installation, controls, examples, verification and rollback.
- [Domain glossary](CONTEXT.md) defines models, providers, lineage and Editor concepts.
- [Workflow states](docs/state-machines.md) maps user actions to the code that handles them.
- [Engineering history](docs/wiki/index.md) records design decisions and dated verification results.
- [Design guide](docs/DESIGN.md) describes the visual language.
- [Project website](https://rupertgermann.github.io/ai-image-aura/) is published from [docs/index.html](docs/index.html).
- [Agent guides](docs/agents/) cover issues, triage and domain documentation.

## License

This project is released under the MIT License. See `LICENSE` for details.
