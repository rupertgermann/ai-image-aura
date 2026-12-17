# Run AURA's local image server

Run `scripts/local-image-server.sh` from the AURA checkout. You need Bash, Git, CMake, a C++ toolchain, curl, and Python 3.9 or later. On macOS, install the Xcode command line tools for the Metal build. The launcher defaults to Metal on macOS, CUDA when `nvcc` is present, and CPU elsewhere. Use `BACKEND=vulkan` or `BACKEND=cpu` to select a different installed toolchain.

## Install and connect

For all eight standard model IDs (about 90 GB of weights), complete the [Hugging Face setup](../README.md#download-more-local-image-models) and run `scripts/local-image-server.sh download all`. To add or remove individual models, stop the server and run `scripts/local-image-server.sh manage`. Use the arrow keys and Space, then Enter to review and `y` to confirm. Unchecking a model marks its weights for permanent deletion. The list includes both Qwen checkpoints and native Ideogram. The BF16 and NF4 runtimes are separate, so an installed alternative can still appear after you remove native Ideogram.

For the default pair only, run the following commands.

```sh
scripts/local-image-server.sh setup
scripts/local-image-server.sh serve
```

Bare `setup` prepares Qwen Image 2.1 base, Qwen Image 2.1 Turbo, and FLUX.2 klein 4B. Bare `serve` lists installed standard routes with the expected binary and complete weights. It skips MiniMax even when the weights are already installed. It prefers Qwen Turbo when both Qwen checkpoints are installed. Set `QWEN_VARIANT=qwen` before `serve` to use the base checkpoint. Both checkpoints use the model ID `qwen-image-2.1`.

1. Open AURA and go to **Settings → Local server**.
2. Enter `http://127.0.0.1:1234`, choose **Save**, and select **Test connection**.
3. Under **Check model capabilities**, select a model ID. Check readiness, runtime, revisions and supported operations in the code block. A listed ID alone does not establish that the weights have produced an image. [See the Settings panel](screens/Settings.jpg).
4. Choose a ready model in **Generate** or **Editor**. If the operation is missing, check the selected preset and companion files, restart the launcher and test the connection again. For decomposition, open **Editor → Qwen-Image-Layered**.

Add a preset by name when you need it. You can install or serve any subset, including a single route.

```sh
scripts/local-image-server.sh setup z-image-turbo
scripts/local-image-server.sh serve z-image-turbo
```

For direct execution without llama-swap, run `scripts/local-image-server.sh start z-image-turbo`. Both modes expose the configured model ID in `GET /v1/models`. With `serve`, llama-swap starts inference on the first request for a model and unloads the previous model when it switches. Settings can read the installed route and reported revisions before a load.

`SD_HOME` defaults to `~/sd-cpp`. Set `SD_HOME`, `SD_PORT`, and `SD_ORIGINS` on both terminals when you use a separate install, port, or browser origin. The public listener defaults to loopback. `SD_ORIGINS` accepts a comma-separated list of exact browser origins and defaults to `http://localhost:5173,http://127.0.0.1:5173`.

```sh
export SD_HOME=/path/to/local-image-models
export SD_PORT=12620
export SD_ORIGINS=http://127.0.0.1:5183
scripts/local-image-server.sh setup qwen-image-layered
scripts/local-image-server.sh serve qwen-image-layered
```

For a different AURA origin, copy the scheme, host, and port from the browser address bar and omit the path. Set `SD_ORIGINS` before launching the server. Command-line clients on the loopback address work without an `Origin` header. The launcher starts its backends on separate loopback ports. Point AURA at the launcher port so it uses the configured origins and model IDs.

## Choose a preset

The sizes in the table are decimal GB for the named model and its companion files. A shared file counts once per installation. The existing Qwen and FLUX.2 install takes about 26 GB with the default quantizations. Disk size and peak CPU or GPU memory differ. Choose a system with additional memory for the encoder, image dimensions, and reference count you need. The Metal verification machine is a MacBook Pro with M2 Max and 96 GB of unified memory on macOS Sonoma 14.8.9. Minimum hardware for the new routes remains unmeasured.

| Preset and model ID | AURA operations | Diffusion checkpoint and companion files | Download |
| --- | --- | --- | --- |
| `qwen`, `turbo` → `qwen-image-2.1` | Generate, ordered references, painted edits, RGBA | `qwen_image_2.1-Q4_K.gguf` or `qwen_image_2.1_turbo_Q8_0.gguf`, `qwen_image_2.1_vae_bf16.safetensors`, `Qwen3VL-8B-Instruct-Q4_K_M.gguf`, `mmproj-Qwen3VL-8B-Instruct-F16.gguf` | 11.1 GB base or 14.5 GB Turbo |
| `klein` → `flux-2-klein-4b` | Generate, ordered references, painted edits, Archive replay | `flux-2-klein-4b-Q8_0.gguf`, `Qwen3-4B-Q4_K_M.gguf`, `flux2-vae.safetensors` | 7.1 GB |
| `z-image-turbo` | Generate and Autopilot from text | `z_image_turbo-Q4_K.gguf`, `Qwen3-4B-Instruct-2507-Q4_K_M.gguf`, `flux1-vae.safetensors` | 6.7 GB |
| `krea-2-turbo` | Generate and Autopilot from text | `Krea-2-Turbo-Q4_K_M.gguf`, `Qwen3VL-4B-Instruct-Q4_K_M.gguf`, `wan_2.1_vae.safetensors` | 10.0 GB |
| `moss-image-sft` | Generate from text or layout JSON, Autopilot from text | `MOSS-Image-SFT-Q4_K.gguf`, `Qwen3.5-9B-Q4_K_M.gguf`, `moss-qwen35-tokenizer.json`, `flux2-vae.safetensors` | 9.4 GB |
| `flux-3-image-klein` | Generate, Autopilot and Editor with ordered references | `flux-3-image-klein.safetensors`, `Qwen3VL-4B-Instruct-Q4_K_M.gguf`, `flux2-vae.safetensors` | 13.9 GB |
| `minimax-h3-image` ([opt-in](#minimax-h3-image-opt-in)) | Generate, Autopilot and Editor with ordered references | `minimax_h3_image_pruned_int8_convrot.safetensors`, `qwen3vl_32b_minimax_h3_int8_convrot.safetensors` with vision weights, `minimax_h3_image_vae_fp16.safetensors` | 49.3 GB |
| `qwen-image-layered` | Editor decomposition with editable RGBA outputs | `qwen-image-layered-Q4_K_M.gguf`, `qwen_image_layered_vae.safetensors`, `Qwen2.5-VL-7B-Instruct.Q4_K_M.gguf` | 17.8 GB |
| `ideogram-4.6-dev` | Local screened native generation and reference edits | `ideogram_4.6_int8_convrot.safetensors`, `Qwen3VL-8B-Instruct-Q4_K_M.gguf`, `flux2-vae.safetensors`, local screeners | 18.3 GB |
| `ideogram-bf16`, `ideogram-nf4` → `ideogram-4.6-dev` | Screened generation, reference edits, Magic Prompt, and Snapback. BF16 also supports image LoRAs. | Publisher BF16 or NF4 snapshot with Magic Prompt and the adapter's local screening models | 41.3 GB BF16 or 17.6 GB NF4 |

Z-Image-Turbo, MOSS-Image-SFT, and Qwen-Image-Layered publish under Apache 2.0. `setup` can fetch their weights and companion files without sign-in. [Z-Image-Turbo](https://huggingface.co/Tongyi-MAI/Z-Image-Turbo) · [MOSS-Image-SFT](https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT) · [Qwen-Image-Layered](https://huggingface.co/Qwen/Qwen-Image-Layered)

### Install Krea, FLUX 3, or MiniMax weights

For automatic installation, follow [Download more local image models](../README.md#download-more-local-image-models). After checking access, run `scripts/local-image-server.sh download` for Krea, FLUX 3 and native Ideogram, or append individual preset names. This command uses your local `hf` login for the pinned checkpoints. The existing `setup` command still supports manually supplied checkpoints.

For manual installation, create the `models` directory in your chosen `SD_HOME`, or use `~/sd-cpp/models` with the default install. Copy or link the named authorized checkpoint there before running `setup` for that preset. The launcher checks complete file sizes. Use the exact source revision below. `hf auth login` and `hf download` run in your terminal if Hugging Face requires sign-in. Keep the token in Hugging Face's local credential store.

- **Krea 2 Turbo.** Review the gated upstream model terms and obtain `TURBO/Krea-2-Turbo-Q4_K_M.gguf` from the revision `9721c3e` of the quantized checkpoint. Copy it to `Krea-2-Turbo-Q4_K_M.gguf` under the models directory. The Community License covers commercial use below its revenue threshold and sets conditions for distribution and content filtering. For single-user local use, review the prompt before each run and the generated image before you save or share it. For automated use, set up appropriate filtering for the deployment. Validate your filtering before serving the route to others. [Publisher access](https://huggingface.co/krea/Krea-2-Turbo) · [Q4_K_M file](https://huggingface.co/realrebelai/KREA-2_GGUFs/tree/9721c3ec932c43dff6dbb5793a816d9ad105277f/TURBO) · [Community License, sections 2–4](https://github.com/krea-ai/krea-2/blob/db3984fbc6e13b34c0064990fc2d95ac64d00058/assets/hf_samples/LICENSE.pdf)
- **FLUX 3 Image Klein.** Accept the FLUX Kommunity License for the distilled checkpoint. Download `model.safetensors` from `3b767ff9b5261d71645e2ec49d87d298d955238d` and place it in the models directory as `flux-3-image-klein.safetensors`. `setup flux-3-image-klein` reuses the FLUX.2 VAE if present. Select a local vision model in AURA to expand prompts and ordered references for FLUX 3 without a hosted service. [Publisher access and license](https://huggingface.co/black-forest-labs/flux-3-image-klein) · [Prompt upsampling](https://github.com/black-forest-labs/flux-3-image-klein/blob/bfc8889a4497f846416f253a3972a1941ac698b9/README.md#prompt-upsampling)

### MiniMax-H3-Image opt-in

AURA’s code is MIT-licensed. MiniMax weights and outputs have [separate terms](https://huggingface.co/MiniMaxAI/MiniMax-H3-Image/blob/main/LICENSE). The Community License excludes the EU, UK, South Korea and US, including use and display of outputs. In Germany, [request written authorization](https://platform.minimax.io/console/license) covering your intended use before proceeding. Check the grant’s requirements for safeguards, reporting, distribution and downstream users. Neither Hugging Face access nor a confirmation in AURA grants permission.

`download`, `download all` and bare `serve` skip MiniMax. Restart a previously running launcher with bare `serve` to remove the route. Existing weights stay on disk. In `manage`, the bulk keys `a` and `n` leave the MiniMax selection alone. Use Space on its row to install or mark it for removal. The picker skips automatic repair of partial MiniMax installations.

Only if authorized, use these commands to install or repair the weights and then serve MiniMax alongside the default pair. The explicit list determines which routes the launcher exposes.

```sh
scripts/local-image-server.sh download minimax-h3-image
scripts/local-image-server.sh serve turbo klein minimax-h3-image
```

For each explicit MiniMax `download`, `setup`, `serve`, `start` or `test`, review the notice and type `AUTHORIZED` in the terminal if the conditions are met. Empty input, other answers and non-interactive calls leave MiniMax disabled. Opting in once does not enable automatic starts.

In **Settings → Local server**, select **Test connection**. If the server reports MiniMax, review the terms and check the authorization box to enable it for that URL in the current tab. This also applies to older or independently managed servers. The selection survives a reload. Uncheck the box to block new requests, even if the server is offline. This does not stop a running server or cancel an existing job.

Run `python3 -B scripts/verify-minimax.py` to exercise the launcher with disposable placeholder files, simulated downloads and a stub server. No MiniMax model or provider account is needed.

For manual setup, supply `minimax_h3_image_pruned_int8_convrot.safetensors`, `qwen3vl_32b_minimax_h3_int8_convrot.safetensors`, and `minimax_h3_image_vae_fp16.safetensors` from revision `bacff39` of the Comfy-Org checkpoint. Licensing and deployment decisions are tracked in #227. [Weight files](https://huggingface.co/Comfy-Org/MiniMax-H3-Image/tree/bacff39403ac8e4a4cb6e34d5a130455b3da3bf2) · [Issue #227](https://github.com/rupertgermann/ai-image-aura/issues/227)

### Install a screened Ideogram runtime

Use the model agreement for the selected snapshot. For the native route, run `scripts/local-image-server.sh download ideogram-4.6-dev` with Python 3.12 installed. For manual installation, obtain `diffusion_models/ideogram_4.6_int8_convrot.safetensors` from revision `d93b247` and place it in the models directory. Run `setup ideogram-4.6-dev` to install the pinned Metal or other native build and the adapter's local Python environment. The adapter checks text, references, and outputs with local screeners. It uses a private authenticated connection to the native backend. [Native checkpoint](https://huggingface.co/ideogram-ai/Ideogram-4.6-dev-Comfy/tree/d93b2476272e07ca999f8931ed950b7d8691c2ac) · [Weight agreement](https://github.com/ideogram-oss/ideogram4.6/blob/8d4685de27e2ba222dee8c757842c923f4cbb67d/model_licenses/LICENSE-IDEOGRAM-4-6-NON-COMMERCIAL) · [Screening requirements](https://github.com/ideogram-oss/ideogram4.6/blob/8d4685de27e2ba222dee8c757842c923f4cbb67d/docs/safety.md#inference-time-filters)

For all three Ideogram presets, the local text and image checks automatically use PyTorch's CUDA or ROCm backend (`cuda`), Apple Metal (`mps`), or CPU if neither GPU backend is available. The adapter logs the device and elapsed time for each check. With llama-swap, look for `Ideogram text screening` and `Ideogram image screening` in the upstream logs. If a check fails, the adapter blocks the affected result.

For the adapter, install Python 3.12 and run one of these explicit setup commands. Setup uses your local Hugging Face sign-in for gated weight snapshots. `IDEOGRAM_CACHE` defaults to `$SD_HOME/ideogram` and stores the Python environment, snapshots, and screening weights. Use the CUDA or ROCm PyTorch wheel index for the NF4 setup on compatible hardware. [BF16 snapshot](https://huggingface.co/ideogram-ai/Ideogram-4.6-dev) · [NF4 snapshot and hardware](https://huggingface.co/ideogram-ai/Ideogram-4.6-dev-nf4#model-zoo)

```sh
scripts/local-image-server.sh setup ideogram-bf16
scripts/local-image-server.sh serve ideogram-bf16
```

```sh
scripts/local-image-server.sh setup ideogram-nf4
scripts/local-image-server.sh serve ideogram-nf4
```

Select one Ideogram runtime per launcher. Bare `serve` prefers native, then BF16, then NF4. Settings shows the runtime and available operations. Verify the adapter's readiness under `/upstream/ideogram-4.6-dev/aura/v1/capabilities` with llama-swap, or `/aura/v1/capabilities` with `start`. Native serves plain text and JSON with reference edits. Switch to a ready BF16 or NF4 adapter for Magic Prompt and Snapback. Select BF16 for user image LoRAs. [Native sampler and limits](https://github.com/leejet/stable-diffusion.cpp/blob/1f843098c1f25f432846aa7e4fc11011b53ff51c/docs/models/ideogram4.md)

When you select Ideogram, AURA waits up to five minutes for the runtime and local safety checks to finish loading. Switching models stops the wait. If the adapter restarts just before generation or editing and returns its startup HTTP 503, AURA waits for readiness and retries once. Scripts that call the server directly should check for `ready: true` on the Ideogram capabilities entry before submitting an image request.

To install a compatible image LoRA for BF16, place `<name>.safetensors` in `$IDEOGRAM_CACHE/adapters/`. Select the adapter and strength in the model controls. For an adapter trained with caption dropout, add a same-stem `<name>.json` beside the weights with `{"captionDropout":true}`. AURA can then send the adapter's guidance scale and negative prompt. [Ideogram image LoRA examples](https://github.com/ideogram-oss/ideogram4.6/tree/8d4685de27e2ba222dee8c757842c923f4cbb67d/examples/lora_training)

## Local model controls

Start with the [model comparison](../README.md#supported-models) for resolutions, reference limits and recommended steps. Z-Image-Turbo and Krea 2 Turbo take text only. MOSS also accepts a layout. For reference edits with Qwen Image 2.1, FLUX.2, FLUX 3, MiniMax or Ideogram, keep the input order deliberate. In the Editor, the target comes first, followed by any composition context and then your references. For painted edits, check [mask support](../README.md#local-painted-masks). FLUX 3 requires a runtime that explicitly reports `transformMask` for that route.

In **Generate** or **Editor → AI transform**, leave **Steps** empty for the server default, select **Recommended** for the checkpoint preset or enter an integer from 1 to 100. If AURA cannot distinguish the two Qwen checkpoints, use 4 for Turbo or 20 for Base. MiniMax always runs six steps. A runtime with fixed steps can show **Clear saved override** when a draft contains another value. Restart an older native Ideogram adapter if it still reports a fixed 12 steps.

For [local Autopilot](../README.md#local-autopilot), use natural language. In Generate, choose **Single Shot** for the JSON prompt modes below. AURA leaves style modifiers out of verbatim JSON.

### MOSS Layout JSON

Install or upgrade the MOSS preset with the first command. It reuses complete weights and builds a separate `1f84309` server with the AURA `moss-layout-v1` patch. Stop an existing launcher before starting the updated server. Use the normal `serve` command to keep all installed standard models available.

```sh
scripts/local-image-server.sh setup moss-image-sft
scripts/local-image-server.sh serve
```

The SFT Q4_K checkpoint uses 3.33 GB, the Qwen3.5-9B Q4_K_M encoder 5.68 GB, its external tokenizer 20 MB and the shared FLUX.2 VAE 336 MB. The model is [Apache 2.0 licensed](https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT). In Settings, check that the MOSS runtime revision ends in `-moss-layout-v1`. Custom `SD_CPP_NEW_REF` revisions other than the tested commit use their upstream encoder.

In **Generate**, choose **MOSS-Image-SFT → Single Shot → Layout JSON**. Set **Width** to 640, **Height** to 448, **Seed** to 42 and **Steps** to 20. Paste this complete [MOSS layout](https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT#layout-to-image-generation).

```json
{
  "summary": {
    "meta": ["poster"],
    "canvas": "single",
    "caption": "A cream event teaser with dark navy RADTAG lettering and a red bicycle."
  },
  "items": [
    { "label": "text", "caption": "Bold uppercase letters", "text": "RADTAG", "bbox": [-140, -300, 140, -40] },
    { "label": "object", "caption": "A red bicycle, seen from the side", "bbox": [-155, 30, 155, 300] }
  ],
  "bbox_coord_space": "abs_centralized",
  "bbox_format": "yxyx"
}
```

For the mirrored poster, change only the text box to `[-140, 40, 140, 300]` and the bicycle box to `[-155, -300, 155, -30]`. Coordinates are integer pixels in the order `[top, left, bottom, right]`, measured from the **center** of the image. Keep the edges inside the selected dimensions. Layout boxes guide the model and do not clip the rendered pixels.

AURA sends and archives your exact JSON. The patched MOSS encoder removes formatting whitespace outside strings and reads arrays literally. This prevents the prompt weighting parser from stripping the brackets around coordinates. Plain prompts retain their usual weighting syntax. Replay checks the saved runtime revision. To use an older layout on the new runtime, paste its original JSON into a fresh generation with the same dimensions and seed.

### FLUX 3 bounding boxes

Configure a [local vision model](../README.md#local-autopilot) for FLUX 3 prompt expansion, including Single Shot and Editor edits. With no references, enter “A red bicycle against a white wall” in the prompt field. Open **FLUX bounding boxes** and paste this array into **Bounding boxes JSON**.

```json
[
  { "id": "bicycle", "desc": "red bicycle", "bbox": [0.2, 0.5, 0.9, 0.95] }
]
```

These coordinates use `[top, left, bottom, right]` from **0 to 1**, starting at the top left. The bicycle occupies the right side. Give each box a unique ID. For an edit, identify the first input as `ref_image_0` and give its source and target boxes separately. For example, move a bicycle from left to right with one input image.

```json
[
  { "id": "bicycle", "desc": "red bicycle", "from": "ref_image_0",
    "src_bbox": [0.2, 0.05, 0.9, 0.5], "tgt_bbox": [0.2, 0.5, 0.9, 0.95] }
]
```

AURA preserves the specified geometry during expansion. When both FLUX versions support an operation, the picker marks FLUX 3 as preferred. Replaying a saved FLUX.2 step keeps FLUX.2.

### Ideogram captions and edits

Use a loopback URL and check which [Ideogram runtime](#install-a-screened-ideogram-runtime) is active. Each runtime screens prompts, references and results locally. Reference capacity depends on the token budget of the resized inputs.

- **All runtimes** accept Plain text and Verbatim JSON. For JSON, choose Strict or Warnings validation. Start with a random seed or enter a fixed one. Set both dimensions in multiples of 16, from 256 to 8192 pixels per side, with at most 4096 × 4096 pixels in total and an aspect ratio up to 6:1. Leave both blank to use the first image's dimensions for an edit when supported.
- **BF16 and NF4** add Magic Prompt, advanced sampling (Mu, Std and Alpha) and Snapback. Snapback requires an output matching the first input's dimensions.
- **BF16** also accepts an installed image LoRA and strength. A LoRA trained with caption dropout can expose guidance scale and a negative prompt.

After a run, inspect **Effective caption** and any warnings. Choose **Use effective caption** to start a Single Shot from that caption. [See the generation controls](screens/Generate.jpg).

### Separate and save layers

Open **Editor → Qwen-Image-Layered**. Choose **Visible composition** or **Selected raster layer**. The second option requires one visible raster layer to be selected. Set **Layer count** to 2–8 and click **Decompose into layers**. Qwen-Image-Layered has its own Steps field with a six-step recommendation. The square working size is 320 × 320 pixels and changes with the aspect ratio. AURA checks the reconstruction and each RGBA layer before replacing the visible target. Undo restores the previous stack. Save a copy and reopen it to keep working on the individual layers.

### Inspect and replay a run

Open [Archive details](screens/Detail.jpg) to compare requested settings with actual dimensions, steps, seed and sampler where available. A saved local run can include the effective caption and runtime, weights and adapter revisions. Replay reuses the saved FLUX 3 caption without a second expansion. If a revision is unavailable, check the active preset and saved run before retrying. Matching settings alone cannot guarantee identical pixels.

## Verify generation and editing

Run the smoke command from a second terminal with the same `SD_PORT` and `SD_ORIGINS`. The command verifies the route, checks a configured browser preflight, and leaves request JSON and PNGs in the printed temporary directory.

```sh
NO_OPEN=1 scripts/local-image-server.sh test qwen-image-2.1
NO_OPEN=1 scripts/local-image-server.sh test flux-2-klein-4b
NO_OPEN=1 scripts/local-image-server.sh test z-image-turbo
NO_OPEN=1 scripts/local-image-server.sh test moss-image-sft
NO_OPEN=1 scripts/local-image-server.sh test qwen-image-layered
```

Z-Image uses a 1024 × 1024 bilingual sign prompt. Krea uses a text-only style prompt. MOSS generates a plain-text image and the two 640 × 448 posters above on the native job endpoint. Inspect both PNGs for readable lettering and a complete bicycle on opposite sides. Qwen checks transparency and a reference edit. FLUX 3, MiniMax and Ideogram also submit an edit with two ordered references. The Qwen-Image-Layered smoke sends a non-square source to `/sdcpp/v1/img_gen`, polls the returned job on the same route, and verifies three ordered PNGs. The first is a reconstruction. The next two are the editable RGBA layers.

For a dry connection check, `curl -fsS http://127.0.0.1:1234/v1/models` lists the configured models. `serve` exposes native async and capability routes under `/upstream/<model-id>/`. `start` exposes those routes at the server root. For a live browser check, generate the same fixture in AURA, save it to **Archive**, and reopen it. For Qwen-Image-Layered, use **Editor → Qwen-Image-Layered → Decompose into layers** and verify that the foreground moves independently and the new layers survive save and reopen.

After setup, keep the image and vision servers on loopback. A local Autopilot run uses the selected local vision server for prompt creation and evaluation. FLUX 3 prompt expansion also uses the selected local vision server. Run the application and both backends with outbound access blocked to verify your installation offline.

### Real-weight verification

All eight standard model IDs produced images or editable layers on the M2 Max. The [milestone report](https://github.com/rupertgermann/ai-image-aura/issues/232) links to the requests, sample images and hardware notes. Timings are individual runs, not benchmarks.

| Route | Checks on M2 Max, macOS 14.8.9 |
| --- | --- |
| Qwen Image 2.1 Turbo | Managed llama-swap discovery, native capabilities, and a 256 × 256 generation through `88411ef` with the original Turbo sampler. Editor painted-mask edits and Archive replay preserved the unpainted pixels. |
| FLUX.2 klein 4B | A 256 × 256 generation and reference edit through direct `start klein` with outbound access blocked. Direct capabilities and one-model llama-swap discovery also passed. Editor painted-mask edits and Archive replay preserved the unpainted pixels. |
| Z-Image-Turbo | A 1024 × 1024 sign read `GARDEN` and `花园` through llama-swap and Metal `88411ef` with outbound access blocked. The cold request took 139 seconds. The browser test generated and replayed a byte-identical PNG, then completed a local Autopilot run. [#226](https://github.com/rupertgermann/ai-image-aura/issues/226) |
| MOSS-Image-SFT | With the `1f84309` Metal build and `moss-layout-v1`, both original [#228](https://github.com/rupertgermann/ai-image-aura/issues/228) posters put RADTAG and the bicycle on opposite sides without overlap. Generate took 74.0 s with text on the left and 63.2 s with text on the right at 640 × 448, seed 42, 20 steps. Plain Single Shot and one local Autopilot iteration with Qwen4 also passed at 1024 × 1024. |
| Qwen-Image-Layered | The editor separated a 512 × 512 teapot image into two 320 × 320 RGBA layers in 140 seconds on Metal `88411ef` using the six-step default. The shadow stayed on the background. A second test split a 1248 × 832 Krea image into two 384 × 256 layers in 106.5 seconds. Moving the foreground, undo, redo, saving a copy and reopening it from Archive preserved independent editing. [#229](https://github.com/rupertgermann/ai-image-aura/issues/229) |
| Krea 2 Turbo | The [single-frame VAE](#single-frame-vaes-on-metal) produced a 1248 × 832 teapot at eight steps. Archive replay returned a byte-identical PNG. Local Autopilot completed one iteration with Qwen4. The single-user check used manual review and did not test filtering for a shared deployment. [#225](https://github.com/rupertgermann/ai-image-aura/issues/225) |
| FLUX 3 Image Klein | Qwen4 expanded the prompt and evaluated a 16-step image with the bicycle on the requested side. Ten ordered references passed. An eleventh was blocked. A two-reference Editor replay reproduced identical pixels with the saved caption. The default route keeps painted masks hidden. [#224](https://github.com/rupertgermann/ai-image-aura/issues/224) |
| Ideogram 4.6 dev | AURA generated and displayed a 512 × 512 PNG in 145.6 seconds with the native INT8 preset on Metal `1f84309`, including offline text and image screening. A [later eight-step comparison](https://github.com/rupertgermann/ai-image-aura/pull/262) produced identical PNGs with CPU and Metal screening in 157.48 and 77.05 seconds respectively. System load varied. The final native run covered cold starts, JSON lettering, batches, ordered references, edits, Archive replay and local Autopilot. BF16 on Apple Silicon and NF4 on CUDA or ROCm remain unverified. [#220](https://github.com/rupertgermann/ai-image-aura/issues/220) |
| MiniMax-H3-Image | Fixture tests covered opt-in, requests and replay. Real-weight verification remains blocked pending authorization for EU use. [#227](https://github.com/rupertgermann/ai-image-aura/issues/227) |

## Single-frame VAEs on Metal

With the pinned Metal build, `serve` and `start` automatically prepare a local copy of each selected Krea 2 Turbo or Qwen Image Layered VAE. Existing installations only need a launcher restart. Each copy takes about 94 MB under `$SD_HOME/models/.cache/<revision>/`. This needs no downloads or additional Python packages.

Krea generates still images and Qwen decodes each layer separately. With a single frame, the two preceding frames in the causal convolution are zero. Keeping only the current frame's kernel lets Metal use the faster 2D operation. These copies are for still images only. Rounding can change individual pixel values, including alpha.

On the M2 Max, we compared a teapot, a fox and a potted plant using matching seeds. Krea's mean decode time at 512 × 512 and eight steps fell from 22.77 s to 1.31 s. For Qwen at 320 × 320 and six steps, decoding the reconstruction and two layers took 1.56 s on average, down from 26.75 s. Both Qwen runs used the same original Krea images. Across these samples the largest channel differences on a 0–255 scale were 1 for Krea RGB, 6 for Qwen RGB and 10 for Qwen alpha.

Look for `single-frame-v1` in the startup log or in **Settings → Local server → Check model capabilities**. The launcher checks the original and derived files against known SHA-256 hashes, rebuilds damaged copies and falls back to the original if conversion fails. Other backends and custom server revisions keep their original weights. Removing the model through `manage` includes its derived copy in the confirmation list.

AURA records the active VAE in the weight revision. To replay an older run that used the original weights, stop the launcher and run

```sh
SINGLE_FRAME_VAE=0 scripts/local-image-server.sh serve
```

Select **Test connection** again. Restart without the override to return to the optimized weights.

## Update or roll back

The launcher uses `88411ef` for Qwen Image 2.1, FLUX.2, Z-Image, Krea, and Qwen-Image-Layered. Qwen Turbo uses that revision's flow schedule and its existing `max_shift` setting. FLUX 3, MOSS, MiniMax and native Ideogram use `1f84309`. Build the newer revision from source if you run macOS Sonoma. The published arm64 binary required macOS 26 on the Sonoma verification machine. [Legacy source](https://github.com/leejet/stable-diffusion.cpp/tree/88411ef1e0688ff2df1010aeeb5d92b2d8cea2be) · [Newer release](https://github.com/leejet/stable-diffusion.cpp/releases/tag/master-1218-1f84309)

New builds go under `$SD_HOME/builds/<revision>/<backend>/`. The patched MOSS build adds `-moss-layout-v1` to the revision directory and leaves the shared upstream binary intact. `setup` can also reuse an existing matching build under `$SD_HOME/stable-diffusion.cpp/build/`. Downloads use `$SD_HOME/models/.cache/<revision>/` and can reuse complete named files from `$SD_HOME/models/`. The same FLUX.2 VAE can serve FLUX.2, FLUX 3, MOSS, and native Ideogram. Krea and FLUX 3 share the Qwen3-VL-4B encoder. Native Ideogram can reuse the Qwen3-VL-8B encoder used by Qwen Image 2.1.

For a failed Hugging Face transfer, retry `download` with the affected preset names. For a curl transfer, rerun the original command to resume its `.part` file. Each file gets up to five transfer attempts. An attempt times out if the connection takes more than 20 seconds to start or the download stays below 32 KiB/s for 45 seconds.

Stop the launcher with Ctrl-C before changing the active routes. For a legacy-only rollback, restart with the legacy presets.

```sh
scripts/local-image-server.sh serve turbo klein
```

Use the same Local server URL in Settings and test the connection again. An archive entry with model ID `flux-2-klein-4b` continues to use that route. To test a different build, give `SD_CPP_REF` for the older group or `SD_CPP_NEW_REF` for the newer group a full commit SHA. Use the same variable for `setup` and `serve`. Restore the pinned selection by unsetting the override. `REBUILD=1` rebuilds the selected revision and backend before replacing its cached binary.

`QUANT` selects the Qwen base diffusion GGUF and defaults to `Q4_K`. `TE_QUANT` selects the Qwen3-VL-8B encoder GGUF and defaults to `Q4_K_M`. Set the same values during setup and serving. `STEPS` overrides sampling steps, `OFFLOAD=1` requests CPU offload, `FA=0` skips the explicit diffusion flash-attention flag, and `VERBOSE=1` enables server logs.
