# Local image model milestone

On 2026-12-10, the approved seven-model milestone started from `rupertgermann/ai-image-aura@b914acd`. That baseline already tested the Local server URL in Settings and offered recovery steps. The launcher served Qwen Image 2.1 and FLUX.2 klein 4B through llama-swap. [Milestone #232](https://github.com/rupertgermann/ai-image-aura/issues/232) · [Baseline commit](https://github.com/rupertgermann/ai-image-aura/commit/b914acda85ae99af8d2ceadb5ac46ef90e761cd7) · [Settings recovery #230](https://github.com/rupertgermann/ai-image-aura/pull/230) · [Integration PR #233](https://github.com/rupertgermann/ai-image-aura/pull/233)

## Implementation on 2026-12-10

- `rupertgermann/ai-image-aura@31b9a10` added opt-in presets and single-model installs. The launcher kept `88411ef` for the existing routes, Z-Image, Krea, and Qwen-Image-Layered. It used `1f84309` for FLUX 3, MOSS, MiniMax, and native Ideogram. Ideogram's native, BF16, and NF4 paths shared one model ID and local screening. [Runtime commit](https://github.com/rupertgermann/ai-image-aura/commit/31b9a10ff51240b628b3a9f678945103a89757bc) · [Setup and rollback guide](../local-image-server.md)
- `rupertgermann/ai-image-aura@bcc3ba9` wired availability and runtime capabilities into Settings, Generate, Autopilot, and Editor. The saved local run carried the model and revisions, effective caption, ordered inputs, and per-result parameters used by Archive ZIP and replay. Editor applied Qwen decomposition as one undoable change after validating the reconstruction and the RGBA layer sequence. [App integration](https://github.com/rupertgermann/ai-image-aura/commit/bcc3ba92b221b2dc73725fc546027a123afad009)

## Verification on 2026-12-10

- At `rupertgermann/ai-image-aura@bcc3ba9`, lint, build with TypeScript checking, 349 Vitest cases, and 18 targeted Chromium fixture cases passed. The Chromium cases covered discovery, local Autopilot, MOSS Unicode JSON replay, FLUX 3 captioning and image limits, Ideogram result-slot replay, MiniMax input ordering, and Qwen RGBA layers across undo and Archive reopen. A fixed-position brush click had also failed on `b914acd`. The affected draft provenance cases passed after the fixture clicked the center of the canvas. Chromium artifacts (`/private/tmp/aura-232-reviewed-browser`) · Baseline brush result (`/private/tmp/aura-232-offline-baseline-rerun`)
- The Z-Image smoke at `rupertgermann/ai-image-aura@31b9a10` used Metal `88411ef` behind llama-swap v256 on an M2 Max with 96 GB of unified memory and macOS 14.8.9. One cold offline request took 139.2 seconds with eight Euler steps and CFG 1. It returned a 1024 × 1024 sign that read `GARDEN` above `花园`. Smoke report, request, and PNG (`/private/tmp/aura-native-models.6By92I/evidence/aura-image-smoke-zhuhpi84/verification.md`) · [Z-Image #226](https://github.com/rupertgermann/ai-image-aura/issues/226)
- The MOSS-Image-SFT preset from `rupertgermann/ai-image-aura@31b9a10` returned two offline 640 × 448 layouts on the same Mac with Metal `1f84309` and seed 42. The requests differed only in bounding box coordinates. The red bicycle moved from right to left. `RADTAG` stayed readable in both images. The first layout wrapped the lettering across two lines on the left. In the mirrored layout the lettering spanned the canvas. The native jobs took 69.3 seconds and 62.8 seconds. First layout report (`/private/tmp/aura-native-models.6By92I/evidence/aura-image-smoke-u2argwkd/verification.md`) · Mirrored layout report (`/private/tmp/aura-native-models.6By92I/evidence/aura-image-smoke-1edqa4sh/verification.md`) · [MOSS #228](https://github.com/rupertgermann/ai-image-aura/issues/228)
- The screened Ideogram runtime at `rupertgermann/ai-image-aura@31b9a10` passed loopback HTTP fixtures for allowed and rejected content, unavailable screening, partial results, and authenticated native routing. The pinned prompt and image screeners also passed allowed and rejected samples. The HTTP checks used inference fixtures. Screening trace (`/private/tmp/aura-ideogram-source.MGrU3E/ideogram-screening-trace.json`) · [Ideogram #220](https://github.com/rupertgermann/ai-image-aura/issues/220)

### Live AURA checks on 2026-12-10

At `rupertgermann/ai-image-aura@bcc3ba9`, Chromium and the local backends ran with outbound connections restricted to loopback.

- Z-Image generated and displayed a 1024 × 1024 sign that read `OPEN` above `開門`. Archive replay reused the saved caption and seed. The generated and replayed PNGs had identical SHA-256 digests. One Autopilot iteration evaluated the generated image through local Qwen3-VL. The three image requests took 132.254, 117.290, and 116.241 seconds in order. The Chromium case took 6.3 minutes. Requests, PNGs, Archive ZIP, and evaluation (`/private/tmp/aura-232-final-browser/local-image-models-live-Z--a192f-d-completes-local-Autopilot`)
- Real Qwen Image 2.1 Turbo and FLUX.2 klein 4B masked edits saved and replayed from Archive. All four saved outputs changed pixels inside the brush coverage and left all unpainted RGBA pixels identical. The multipart masks had zero mismatched pixels. Qwen Editor artifacts (`/private/tmp/aura-232-final-browser/editor-live-mask-live-qwen-0b531--and-replays-an-Editor-mask`) · FLUX.2 Editor artifacts (`/private/tmp/aura-232-final-browser/editor-live-mask-live-flux-710d4--and-replays-an-Editor-mask`)
- In a separate Chromium run, Settings discovered ready MOSS-Image-SFT weights. Single Shot generated a 1152 × 864 image in 225.363 seconds. The image reopened in Archive, and the ZIP export contained a byte-identical PNG. One local Autopilot iteration generated a 1152 × 864 image in 226.110 seconds and evaluated it through the local vision server. The browser log recorded two blocked stylesheet requests. Browser artifacts and repeatable temporary harness (`/private/tmp/aura-232-moss-ui.4fk3W9`)

The parallel Chromium run recorded 106 passes and skipped one hosted live case. One Ideogram fixture hit `ERR_ACCESS_DENIED` on loopback `src/main.tsx` before the app mounted. The identical case passed on an isolated rerun, for 107 passes across the two runs. Parallel artifacts (`/private/tmp/aura-232-final-browser`) · Startup failure trace (`/private/tmp/aura-232-final-browser/local-image-models-Ideogra-0d728-nd-LoRA-for-its-result-slot/trace.zip`) · Isolated rerun (`/private/tmp/aura-232-ideogram-rerun`)

### Real-weight checks pending on 2026-12-10

For the outcomes, see the [17 December update](#local-model-acceptance-on-2026-12-17).

The earlier MOSS placement issue was resolved with the separate `moss-layout-v1` build. [Reproduce the two mirrored posters](../local-image-server.md#moss-layout-json). Real Qwen decomposition, Krea's gated checkpoint and content filtering, FLUX 3's real reference layout and painted-edit checks, Ideogram's native and BF16 workflows and NF4 hardware, and MiniMax's authorized real-weight run still needed evidence. #227 also tracked MiniMax licensing and distribution. [MOSS #228](https://github.com/rupertgermann/ai-image-aura/issues/228) · [Qwen-Image-Layered #229](https://github.com/rupertgermann/ai-image-aura/issues/229) · [Krea #225](https://github.com/rupertgermann/ai-image-aura/issues/225) · [FLUX 3 #224](https://github.com/rupertgermann/ai-image-aura/issues/224) · [Ideogram #220](https://github.com/rupertgermann/ai-image-aura/issues/220) · [MiniMax #227](https://github.com/rupertgermann/ai-image-aura/issues/227)

## Launcher contract observed on 2026-12-10

During #232, direct discovery exposed a mismatch between the fixture's alias and the launcher's metadata. The FLUX.2 captures at `rupertgermann/ai-image-aura@31b9a10` showed that `start` and `serve` both returned the configured model ID and `meta.llamaswap.aura_model` in `/v1/models`. `start` set `routing` to `direct`. At `rupertgermann/ai-image-aura@bcc3ba9`, that marker selected root capability and job paths. The llama-swap URLs used `/upstream/<model-id>/`. Build discovery fixtures from captured responses for both modes and assert the resulting capability and job URLs. Direct model list (`/private/tmp/aura-native-models.6By92I/flux2-direct-models.json`) · llama-swap model list (`/private/tmp/aura-native-models.6By92I/flux2-sole-route-models.json`) · [Discovery code](https://github.com/rupertgermann/ai-image-aura/blob/bcc3ba92b221b2dc73725fc546027a123afad009/src/local-images/LocalImageCapabilities.ts)

## Repeat the 2026-12-10 loopback checks

Use a regular macOS terminal, a dedicated checkout, and an isolated `SD_HOME` with Z-Image installed. Install dependencies and Chromium before blocking outbound access. Playwright starts its own Vite server on port 5183. The profile used on Sonoma applies to each command and its child processes. Set `aura_loopback` in each verification terminal.

```sh
npm ci --ignore-scripts
npx playwright install chromium
aura_loopback='(version 1)(allow default)(deny network-outbound (require-not (remote ip "localhost:*")))'
```

Start the launcher. Set `SD_HOME` to the prepared install.

```sh
SD_HOME=/path/to/isolated/sd-home SD_HOST=127.0.0.1 SD_PORT=12617 SD_ORIGINS=http://127.0.0.1:5183 \
	/usr/bin/sandbox-exec -p "$aura_loopback" scripts/local-image-server.sh serve z-image-turbo
```

In a second terminal, run the launcher smoke or the fixture suite. Each writes artifacts to a temporary directory.

```sh
SD_PORT=12617 SD_ORIGINS=http://127.0.0.1:5183 NO_OPEN=1 \
	/usr/bin/sandbox-exec -p "$aura_loopback" scripts/local-image-server.sh test z-image-turbo

aura_results="$(mktemp -d /tmp/aura-232-browser.XXXXXX)"
/usr/bin/sandbox-exec -p "$aura_loopback" npm run test:e2e -- \
	e2e/local-image-models.spec.ts e2e/local-autopilot.spec.ts e2e/editor-draft-provenance.spec.ts \
	--output="$aura_results"
```

For the live Z-Image browser case at `rupertgermann/ai-image-aura@bcc3ba9`, start an installed `llama-server` in a separate terminal with the cached Qwen3-VL-8B model and projector.

```sh
aura_vision_models=/path/to/isolated/sd-home/models
/usr/bin/sandbox-exec -p "$aura_loopback" llama-server \
	-m "$aura_vision_models/Qwen3VL-8B-Instruct-Q4_K_M.gguf" \
	--mmproj "$aura_vision_models/mmproj-Qwen3VL-8B-Instruct-F16.gguf" \
	--alias aura-validation-vision --host 127.0.0.1 --port 12616 --ctx-size 16384
```

Pass both loopback URLs to Playwright.

```sh
aura_live_results="$(mktemp -d /tmp/aura-232-live-browser.XXXXXX)"
AURA_E2E_Z_IMAGE_URL=http://127.0.0.1:12617 AURA_E2E_LOCAL_VISION_URL=http://127.0.0.1:12616 \
	/usr/bin/sandbox-exec -p "$aura_loopback" npm run test:e2e -- \
	e2e/local-image-models.spec.ts --grep 'live Z-Image' --output="$aura_live_results"
```

For the local mask cases, start the launcher with `SD_PORT=12619` and `serve turbo klein`. Run only the two local models under the same profile.

```sh
aura_mask_results="$(mktemp -d /tmp/aura-232-mask-browser.XXXXXX)"
AURA_E2E_LOCAL_BASE_URL=http://127.0.0.1:12619 \
	/usr/bin/sandbox-exec -p "$aura_loopback" npm run test:e2e -- \
	e2e/editor-live-mask.spec.ts --grep 'live (qwen-image-2.1|flux-2-klein-4b)' --output="$aura_mask_results"
```

Run the full browser suite with all three loopback endpoints listening.

```sh
aura_full_results="$(mktemp -d /tmp/aura-232-full-browser.XXXXXX)"
env -u AURA_E2E_OPENAI_API_KEY_FILE \
	AURA_E2E_LOCAL_BASE_URL=http://127.0.0.1:12619 \
	AURA_E2E_Z_IMAGE_URL=http://127.0.0.1:12617 \
	AURA_E2E_LOCAL_VISION_URL=http://127.0.0.1:12616 \
	/usr/bin/sandbox-exec -p "$aura_loopback" npm run test:e2e -- --workers=3 --output="$aura_full_results"
```

The local artifact paths refer to temporary run directories. The committed browser cases preserve the requests and assertions. [Local model browser cases](https://github.com/rupertgermann/ai-image-aura/blob/bcc3ba92b221b2dc73725fc546027a123afad009/e2e/local-image-models.spec.ts) · [Earlier isolated generation verification](generation-verification.md) · [Editor painted-mask verification](editor-painted-masks.md)

On 2026-12-12, `rupertgermann/ai-image-aura@f2dc6ea` added [native Single Shot cancellation](archive-replay-audit.md#save-and-run-outcomes-on-2026-12-12). The [browser checks](../../e2e/local-image-models.spec.ts) simulated stalled jobs and, at `rupertgermann/ai-image-aura@0d638bf`, [stalled discovery](archive-replay-audit.md#review-corrections-on-2026-12-12).

## Local model updates through 2026-12-16

The original seven additions brought the total to nine local image model IDs. The [current model comparison](../../README.md#supported-models) includes the three hosted models, local presets and compatible reasoning models.

- [Model management #258](https://github.com/rupertgermann/ai-image-aura/pull/258) added `download all` and the interactive `manage` command for installing, repairing and removing weights. [Settings #260](https://github.com/rupertgermann/ai-image-aura/pull/260) grouped the selected model's capabilities in a code block.
- [Native Ideogram and Qwen-Image-Layered #259](https://github.com/rupertgermann/ai-image-aura/pull/259) updated offline screening and reduced the square decomposition preset to 320 × 320 at six steps. See the [recorded real-weight checks](../local-image-server.md#real-weight-verification) for the later teapot decomposition and native Ideogram results.
- [Sampling steps #261](https://github.com/rupertgermann/ai-image-aura/pull/261) added checkpoint recommendations and overrides to Generate and Editor, including a separate decomposition control. Archive displays the actual output dimensions even when Generate requested Auto.
- [Ideogram screening #262](https://github.com/rupertgermann/ai-image-aura/pull/262) added GPU selection for the shared screeners. The comparison used the same seed, prompt and eight steps on an M2 Max. Metal and CPU screening produced byte-identical images. CUDA and ROCm were outside that comparison.

## Local model acceptance on 2026-12-17

[Milestone #232](https://github.com/rupertgermann/ai-image-aura/issues/232) closed after real-image checks on all eight standard models and fixture checks for MiniMax. The [verification table](../local-image-server.md#real-weight-verification) records the hardware and coverage for each route.

- [Single-frame VAEs](../local-image-server.md#single-frame-vaes-on-metal) accelerated Krea and Qwen-Image-Layered on Metal. [FLUX 3 prompt expansion](https://github.com/rupertgermann/ai-image-aura/pull/267) passed both previously failing requests with Qwen4.
- [MOSS layouts](../local-image-server.md#moss-layout-json) preserved the two mirrored poster layouts. [Ideogram startup](https://github.com/rupertgermann/ai-image-aura/pull/271) waited for local screening before submission. The Ideogram checks covered native INT8. BF16 and NF4 tests were deferred.
- [MiniMax](../local-image-server.md#minimax-h3-image-opt-in) requires explicit authorization in the launcher and browser. EU licensing and real-weight testing remain open in [#227](https://github.com/rupertgermann/ai-image-aura/issues/227).
