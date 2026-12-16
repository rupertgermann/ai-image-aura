# AURA AI

AURA AI is a local-first browser studio for AI image generation and layered editing. Generate with OpenAI, Google, or your own local image server. Refine results with Autopilot and keep an archive with replayable creative history. Pair a local image model with a local vision model to run Autopilot without a hosted API key. [Set up local Autopilot](#local-autopilot)

The app runs in the browser without an application backend or account. API keys, drafts, archive images, layer assets, and lineage history are stored on your device. Generation and AI editing send prompts and image inputs directly to the selected provider or user-run server; Autopilot also sends goals and images to its selected reasoning provider.

The interface has light and dark modes, monochrome panels, orange accents, and compact controls. See `docs/DESIGN.md` for the Telepathic Instruments reference.

[Project website](https://rupertgermann.github.io/ai-image-aura/) · [Latest release](https://github.com/rupertgermann/ai-image-aura/releases/latest)

## Screens

| Generate | Archive |
|----------|---------|
| ![Generate view](docs/screens/Generate.jpg) | ![Archive view](docs/screens/Archive.jpg) |

| Editor | Detail |
|--------|--------|
| ![Editor view](docs/screens/Editor.jpg) | ![Detail view](docs/screens/Detail.jpg) |

## Current state and features

The app includes Generate, Archive, Editor, and Settings views. It runs locally through Vite and builds as a static browser app.

- Generate one to four images per run with model-specific controls, style modifiers, and reference images from uploads, drag-and-drop, or clipboard paste.
- Use Autopilot to start with your prompt, evaluate the result, and refine it if needed. AURA keeps the best-scoring image and offers starting-prompt creation as an option.
- Build layered compositions with blend modes, image transforms, adjustments, filters, undo, and redo. AI edits create new layers; supported models also accept painted masks.
- Keep drafts across reloads and save editable layers alongside flattened archive previews.
- Search the archive, mark favorites, manage selections, and export ZIP bundles with images, references, layers, and lineage metadata.
- Inspect saved parameters and lineage, replay earlier steps, and branch from a previous generation or edit.
- Inspect API cost breakdowns for image generation and Autopilot reasoning when usage data is available. Missing costs are shown as unavailable or partial.
- Switch between light and dark modes and enable completion notifications for runs that finish in the background.

### Supported models

| Provider | Image models | Autopilot reasoning |
|----------|--------------|---------------------|
| OpenAI | GPT Image 2.6 Flare (`gpt-image-2.6-flare`), GPT Image 2.6 Sunburst (`gpt-image-2.6-sunburst`) | GPT-6.2 Sol (`gpt-6.2-sol`) |
| Google | Nano Banana Pro (`nano-banana-pro`) | Gemini 2.5 Flash (`gemini-2.5-flash`) |
| User-run server | Routes listed below | A downloaded vision model served by Ollama, LM Studio, or a compatible local server |

| Local route | Workflows |
|----------|--------------|
| `qwen-image-2.1`, `flux-2-klein-4b` | Generate, reference edits, painted masks, and legacy Archive replay |
| `z-image-turbo`, `krea-2-turbo` | Text-to-image in Generate and Autopilot |
| `moss-image-sft` | Text-to-image and structured layout prompts in Generate |
| `flux-3-image-klein`, `minimax-h3-image` | Generate and reference edits with ordered images. See [model downloads](#download-more-local-image-models). |
| `ideogram-4.6-dev` | Screened native generation and reference edits. The BF16 and NF4 adapters add Magic Prompt and Snapback. BF16 also supports compatible image LoRAs. |
| `qwen-image-layered` | Editor decomposition into editable RGBA layers |

Hosted models require your own API keys. Local models require compatible weights and runtime components. Local inference has no API charge. See the local setup guide for hardware, license terms, and real-weight verification status. [Local image server setup](docs/local-image-server.md)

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

**1. Choose your models and check access.** The full set needs about 140 GB of model weights at the default quantizations, plus space for builds, Python packages and Ideogram screening models. Shared files count once. For individual sizes and hardware details see the [preset table](docs/local-image-server.md#choose-a-preset).

Qwen Image 2.1, FLUX.2 klein, Z-Image Turbo, MOSS Image SFT and Qwen Image Layered work without a Hugging Face account. For just these five, skip steps 2–3 and use the picker or run `scripts/local-image-server.sh download qwen turbo klein z-image-turbo moss-image-sft qwen-image-layered`.

For the four additional models below, review each model’s terms. Sign in to Hugging Face in your browser and request access on the linked FLUX and Ideogram pages if prompted.

| Preset | Model and access |
| --- | --- |
| `krea-2-turbo` | [Krea 2 Turbo](https://huggingface.co/krea/Krea-2-Turbo) · [Q4 GGUF](https://huggingface.co/realrebelai/KREA-2_GGUFs/tree/9721c3ec932c43dff6dbb5793a816d9ad105277f/TURBO) |
| `flux-3-image-klein` | [FLUX 3 Image Klein](https://huggingface.co/black-forest-labs/flux-3-image-klein) · account approval required |
| `minimax-h3-image` | [MiniMax H3 Image](https://huggingface.co/Comfy-Org/MiniMax-H3-Image) · three files totaling about 49 GB |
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

**4. Install everything or pick models.** Wait for any other setup using the same `SD_HOME` to finish. To install all nine model IDs in one command, run:

```bash
scripts/local-image-server.sh download all
```

This installs both Qwen Image 2.1 checkpoints and the native Ideogram runtime. The two Qwen rows share one model ID. By default the server prefers Turbo. BF16 and NF4 are [alternative Ideogram runtimes](docs/local-image-server.md#install-a-screened-ideogram-runtime) with their own hardware requirements.

For an interactive checklist, stop the running server first and run:

```bash
scripts/local-image-server.sh manage
```

| Key | Action |
| --- | --- |
| ↑ / ↓ or `k` / `j` | Move between models |
| Space | Tick a model to install it or untick an installed model to remove it |
| `a` / `n` | Select all / clear all |
| Enter | Review downloads and exact files to delete. Type `y` to apply |
| Esc / `q` | Cancel without changes |

The picker requires an interactive terminal and Python with `curses`. It recognizes files from previous installations. A checked row marked `+ repair` has a checkpoint but lacks a companion file or working runtime. Leave it selected and confirm to finish setup. Read the removal list carefully. Confirming permanently deletes the listed weights, including matching files directly under `~/sd-cpp/models` and files from the original download script. External symlink targets, files shared with retained presets, server builds, LoRAs and Ideogram’s Python and screening caches stay in place. If any requested installation fails, the picker skips all removals.

For scripted installs, append preset names to `download`, for example `scripts/local-image-server.sh download flux-3-image-klein minimax-h3-image`. Without arguments, `download` still installs just the four models in the table. The launcher checks file sizes, reuses complete weights and installs the required server builds and companion files. If one preset fails, it tries the others, reports the successes and exits with a retry command for the failures. Resolve the cause and run that command. [Manual installation and model requirements](docs/local-image-server.md#choose-a-preset)

**5. Restart and verify.** Stop the previous launcher with Ctrl+C, then start it without preset names to expose all installed models.

```bash
scripts/local-image-server.sh serve
```

In a second terminal, check the model IDs. Adjust the port if you changed `SD_PORT`.

```bash
curl -fsS http://127.0.0.1:1234/v1/models | python3 -c 'import json, sys; print(*(m["id"] for m in json.load(sys.stdin)["data"]), sep="\n")'
```

In **Settings → Local server**, select **Test connection**, then **Check model capabilities**. With the default pair, the three optional models and all four downloads installed, the server lists nine model IDs. Generate and Editor show the models that support the selected operation. Use Qwen Image Layered in **Editor → Decompose into layers**.

In **Generate** and **Editor → AI transform**, set **Steps** to a whole number from 1 to 100 or click **Recommended** to apply the model preset. Clear the field to use the server default. Higher values take longer and may reduce quality on Turbo models. Qwen Image Layered has its own Steps field. MiniMax H3 uses a fixed six-step schedule. If native Ideogram still shows a fixed 12 steps after updating AURA, restart the local image server to load the updated adapter.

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

Use the `sd-server` revision pinned by `scripts/local-image-server.sh` (`88411ef`), with the Qwen Image 2.1 Turbo or FLUX.2 klein 4B model setup from that script. The server must report `init_image` and `mask_image` in `/sdcpp/v1/capabilities` and accept a multipart `mask` at `/v1/images/edits`. For both models on one URL, use the script's `serve` command with llama-swap v256. It routes model IDs `qwen-image-2.1` and `flux-2-klein-4b` and forwards the capabilities check through `/upstream/<model>/sdcpp/v1/capabilities`.

### Local Autopilot

1. Save your loopback image server URL in **Settings → Local server**. Run `scripts/local-image-server.sh setup z-image-turbo`, then `SD_PORT=1257 scripts/local-image-server.sh serve z-image-turbo` to try a text-only model. Use `http://127.0.0.1:1257` in Settings.
2. Start Ollama at `http://127.0.0.1:11434` or LM Studio at `http://127.0.0.1:1234`, using different ports for the two servers. Use a downloaded vision model and a loopback reasoning server that accepts requests without an API token. For Ollama, set `OLLAMA_NO_CLOUD=1` and add the AURA origin to `OLLAMA_ORIGINS` if needed. For LM Studio, enable CORS and use a locally loaded model. [Ollama setup](https://docs.ollama.com/faq) · [LM Studio server settings](https://lmstudio.ai/docs/developer/core/server/settings)
3. In **Settings → Local reasoning (Ollama or LM Studio)**, enter the server URL and select **Test connection**. AURA filters the list to vision models when the server reports model capabilities. Select a model or enter its exact ID manually, then save.
4. In **Generate → Autopilot**, select a local image model and **Local vision model**. Enter your prompt and run Autopilot. Use **Create starting prompt** if you want the local model to draft the first prompt.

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

The Generate view supports:

- [Image model](#supported-models) selection directly in Generate
- Mode toggle between `Single Shot` and `Autopilot`
- Free-form text prompts plus example prompt presets
- `Create starting prompt` is optional and shows a spinner while it runs. Generate errors open in a dismissible dialog.
- [Reasoning model](#supported-models) selection in Autopilot mode
- GPT Image quality options: `low`, `medium`, `high`, `xhigh`, `max`, `auto` (default: `medium`)
- GPT Image size options: `auto`, `1024x1024`, `1536x1024`, `1024x1536`
- GPT Image background options: `auto`, `opaque`, `transparent`
- `Nano Banana Pro` aspect ratio options: `1:1`, `2:3`, `3:2`, `3:4`, `4:3`, `4:5`, `5:4`, `9:16`, `16:9`, `21:9`
- `Nano Banana Pro` resolution options: `1K`, `2K`, `4K`
- `Qwen Image 2.1` aspect ratios: `1:1`, `4:3`, `3:4`, `3:2`, `2:3`, `16:9`, `9:16`
- `Qwen Image 2.1` resolution options: `768`, `1K`, `2K` (default: `768`); background options: `Auto`, `Transparent`
- GPT Image batch size options: `1`, `2`, `3`, `4`
- `Nano Banana Pro` batch size options: `1`, `2`, `3`, `4`
- `Qwen Image 2.1` batch size options: `1`, `2`, `3`, `4`
- `FLUX.2 klein 4B` aspect ratios: `1:1`, `4:3`, `3:4`, `3:2`, `2:3`, `16:9`, `9:16`; resolution options: `1K`, `2K`; batch size options: `1`, `2`, `3`, `4`
- Style, lighting, and palette modifiers that are merged into the request prompt
- Verbatim layout JSON for MOSS and structured captions for Ideogram. Ideogram's BF16 and NF4 adapters also support local Magic Prompt.
- Ordered references for FLUX 3, MiniMax and Ideogram. FLUX 3 expands its prompt with the selected local vision model and saves the caption for replay.
- Configurable Autopilot iteration limit from `1` to `8` (default `2`, including the first image)
- Configurable Autopilot satisfaction threshold from `50` to `100`
- Cost disclosure and confirmation before each Autopilot run, including the selected image and reasoning models
- Live Autopilot progress, best-iteration highlighting, and stopping after the current iteration
- Multiple reference image uploads through file picker, drag-and-drop, and clipboard paste
- `Nano Banana Pro` reference inputs are capped to the first `14` images for provider compatibility
- `Qwen Image 2.1` reference inputs are capped to the first `10` images
- `FLUX.2 klein 4B` reference inputs are capped to the first `4` images
- Reference preview modal with next and previous navigation
- Streaming partial-image previews during single-shot generation for models that support partial streaming
- A batch result grid for multi-image runs with per-slot save, download, use-as-reference, and isolated per-slot failure reporting
- Save all and Clear results actions for batch runs, with confirmation before discarding unsaved images
- Use as Reference to feed a generated result back into the reference set while preserving lineage
- Actual parameter panels show provider-reported values and measured elapsed time. Unavailable values are omitted.
- Save-to-archive, download, and clear-result actions

Prompt-only GPT Image generations use the OpenAI generations endpoint. GPT Image requests with reference images use the OpenAI edits endpoint so the request can include uploaded image inputs. `Nano Banana Pro` generation and reference-guided generation use Google Gemini `generateContent` requests with text and inline image parts. `Qwen Image 2.1` and `FLUX.2 klein 4B` use the local server's OpenAI-compatible image generations and edits endpoints. For Transparent background, AURA adds Qwen's RGBA wording to the request prompt while keeping the saved prompt unchanged; PNG results preserve any alpha channel the model returns.

Batch runs request multiple images per generation. `Nano Banana Pro` fans batch requests out into parallel `generateContent` calls so a failed slot stays isolated while the rest of the batch succeeds. `Qwen Image 2.1` and `FLUX.2 klein 4B` request the whole batch in one local call, so a failed call marks every slot failed.

Saved Generate results use the provider-run reference image snapshot, so archive metadata and lineage reflect the exact images sent to the model even if the visible reference collection changes later.

Autopilot starts with the prompt in Generate and reuses the image settings and references for every iteration. By default it generates the first image and at most one refinement. It scores each image against the goal, including the spelling and legibility of requested text, and uses the best-scoring image's prompt and feedback for any refinement. It keeps that best image as the primary output. Autopilot result slots carry lineage and actual parameter metadata like regular generated results. Hosted reasoning may incur a charge even with a local image model.

Flare is the default image model. Flare and Sunburst share quality, size, background, batch, streaming-preview, and transform-mask controls. Archive images and lineage keep their original model labels. When you reopen a draft or replay a step from GPT Image 2.5, AURA selects the current version of the same variant and restores the compatible controls. GPT Image 2 uses the current Flare for replay. Saved `gpt-5.4` and `gpt-6-sol` reasoning preferences fall back to GPT-6.2 Sol.

### Archive

The Archive view supports:

- Prompt-based search with persisted search text
- Favorites toggle on each image card with a persisted favorites-only filter
- Multi-select image management
- Select-all and deselect-all actions scoped to the current filtered result set
- ZIP export for selected images together with archive manifests, lineage manifests, reference images, flattened images, and layer assets
- Bulk deletion with confirmation
- Image detail modal with prompt copy, metadata display, reference previews, lineage timeline, and step selection
- Model-aware detail metadata for saved image model settings and actual generation parameters
- Lineage replay into Generate for generation, reference-generation, and Autopilot steps
- Lineage replay into Editor for replayable edit branches
- Fork-from-step actions for branching future saves from any recorded lineage step
- Autopilot lineage metadata including goal, iteration number, score, and evaluator feedback
- Previous and next navigation from the detail modal with keyboard arrow support
- Create Similar to transfer prompt, image model, model-specific controls, style controls, and references back into Generate

The lineage detail view can display the currently selected archive image, an ancestor step, or a stored Autopilot iteration preview from the lineage metadata. Archive transfer helpers validate ZIP imports and report missing assets or broken parent references, while the app also supports manifest-based metadata recovery through URL parameters.

Layered archive imports tolerate older and partial archive bundles by recovering the flattened image, available layer assets, manifest metadata, lineage steps, actual parameters, favorites, and reference assets that are present.

### Editor

The Editor view supports:

- A Konva-backed layered canvas with a locked base layer for the opened archive image
- Uploaded raster image layers that become part of the visible composition
- Layer selection, multi-selection, rename, visibility, opacity, lock, blend mode, reorder, move up/down, duplicate, and delete actions
- Layer blend modes: `normal`, `multiply`, `screen`, `overlay`, `darken`, `lighten`, `soft-light`, and `difference`
- Drag reordering of non-base layers and locking to protect a layer from transform edits
- Direct move, scale, and rotation handles for the primary selected non-base layer
- Keyboard nudging of selected layers by `1` pixel, or `10` pixels with `Shift`
- Brightness, contrast, saturation, and quick filters (`Normal`, `B&W`, `Sepia`, and `Soft`) for the composition or one selected layer
- A shared **Effect target** menu for Adjustments, Filters, and Reset adjustments. Unlock an uploaded layer or an AI result layer before changing its effects.
- Collapsible Adjustments and Filters sections
- AI transformation prompts with selectable image models
- AI transform model selection that can inherit the source image model while still allowing an explicit override
- AI transforms targeted to selected visible non-base layers, or to the whole visible composition when no editable layer is selected
- AI transform requests separate the editable source image, composition context, and optional user reference images before provider mapping
- Transform-mask painting with brush and eraser tools and an adjustable brush size for models that support masked edits
- AURA clips OpenAI and local masked results to the painted area, preserving the pixels outside it. Transparent pixels on the result layer reveal the original layers. Switch the composition's **Soft** filter to **Normal** before applying a painted mask. The saved image's lineage **Load in Editor** action restores the prompt, model, and mask.
- `Qwen Image 2.1` and `FLUX.2 klein 4B` AI transforms send the target, composition context, then references (up to ten images total). Both accept painted masks on a [supported local server](#local-painted-masks).
- **Decompose into layers** sends the selected raster layer or visible composition to Qwen-Image-Layered. The local preset uses six steps. The editor requests 320 × 320 pixels for square images and adjusts the dimensions for other aspect ratios. It imports the editable RGBA layers at the original canvas size as one undoable change.
- AI result layers inserted non-destructively above the targeted layer selection
- Optional visual context reference images for edit guidance through file picker, drag-and-drop, or clipboard paste
- Unsaved editor drafts persisted per archive image
- Undo and redo for layer, adjustment, reference, and AI result changes
- Save changes in place
- Save as copy
- Reset adjustments and undoable Revert to saved image controls

Editor saves are recorded in lineage as overwrite, save-as-copy, manual-edit, or AI-edit steps depending on the action taken. Transform masks used for AI edits are stored with the lineage step and replayed back into the editor when an edit branch is reopened. Layered images keep their assets, layer effects, and composition effects alongside the flattened archive preview. A base layer with its own effects remains editable after saving. For a base-only image with composition effects alone, saving bakes those effects into the image. The editor restores the last opened image after a reload.

Editor lineage metadata records the target plan, source image, composition context, reference images, output layer, transform mask, layer stack summary, and save mode needed to summarize or replay an edit branch.

### Settings

The Settings view supports:

- Local OpenAI API key storage in the browser
- Local Google Gemini API key storage in the browser
- Local server URL storage and a connection test that lists model IDs, readiness, runtime details, and reported operations or explains connection errors
- Local reasoning server URL and model ID storage, with a connection test that discovers available vision models
- Saved-key status feedback, masked key entry, and removal by clearing and saving the field
- Hosted model availability after its provider key is saved. Local models appear when their configured server reports a ready route.
- A completion notifications toggle that surfaces a desktop notification when a run finishes while the app is in the background
- Notification readiness status that reflects unsupported browsers and insecure contexts

The sidebar includes a collapsible navigation rail and a light/dark mode toggle. The selected theme persists across reloads.

## Storage Model

The application is designed as a local-first web app.

- Provider API keys, the local image server URL, and the local reasoning server URL and model ID are stored in browser `localStorage`
- View state, theme, sidebar collapsed state, generation drafts, model-specific generation settings, Autopilot settings, archive search, archive favorites filter, completion notification preference, and the last editor image ID are stored in browser `localStorage`
- Current generated batch results, transferred reference payloads, and editor drafts are stored in IndexedDB via `idb-keyval`; older editor drafts migrate from `localStorage` when opened
- Archive image metadata is stored in a browser-local SQLite database via SQLocal
- Qwen archive metadata includes its model, aspect ratio, resolution, background, and requested dimensions
- Layer stack metadata is stored with archive image metadata in SQLocal
- Flattened images, reference images, and per-layer image assets are stored in IndexedDB via `idb-keyval`
- Lineage metadata, including typed Generate, Editor, Autopilot, transform-mask, and actual-parameter metadata, is stored in a browser-local SQLite database via SQLocal
- Favorite flags and API cost ledgers are stored with archive image metadata in SQLocal
- Archive ZIP bundles contain image files, reference files, layer asset files, `archive-manifest.json`, and `lineage-manifest.json`
- Archive import, export, delete, copy, and metadata recovery flows share the same archive manifest and asset ownership language

There is no custom backend service in this repository.

## Provider Integration

The app calls provider APIs directly from the browser.

- OpenAI image generation uses `POST /v1/images/generations`
- OpenAI reference-based generation and editor transforms use `POST /v1/images/edits`
- OpenAI Autopilot reasoning uses `POST /v1/responses`
- Google image generation and editing use Gemini `generateContent`
- Google Autopilot reasoning uses Gemini `generateContent`
- Local servers expose OpenAI-compatible generation and edit endpoints. Native structured requests and Qwen-Image-Layered use `/sdcpp/v1/img_gen` and poll the returned job. Settings discovers models through `/v1/models`.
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

The Chromium suite in `e2e/` has one spec file per workflow: generate, save and
reload; session restoration; Autopilot goal translation and failures; Editor
adjustments, drafts, mask import, and rotated-layer transforms; archive download
and manifest recovery; lineage replay; provider errors; Settings key removal;
themes and contrast; and UI motion. `generate-save-reload.spec.ts` configures a
fake OpenAI key, generates the known `e2e/fixtures/four-colors.png`, saves through
the UI, reloads, and verifies the restored pixels, prompt, and Image model in
Archive. Only provider HTTP responses are mocked; SQLocal, OPFS and IndexedDB run
normally in a fresh browser context with no personal data. Unexpected external
requests are blocked, so no paid API calls are made.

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
  state-machines.md
```

## Documentation

- `CONTEXT.md` defines the repo's domain vocabulary for image models, providers, lineage, and layered editor concepts
- `docs/DESIGN.md` defines the Telepathic Instruments-inspired visual design language used by the app
- `docs/state-machines.md` inventories the app's stateful workflows and the code that owns each transition
- `docs/wiki/` holds generation design and verification notes
- `docs/index.html` is the project website, published at https://rupertgermann.github.io/ai-image-aura/
- `docs/agents/` contains issue-tracking, triage, and domain-documentation instructions

## License

This project is released under the MIT License. See `LICENSE` for details.
