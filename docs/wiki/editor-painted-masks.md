# Editor painted masks

## Provider contract recorded on 2026-11-29

AURA's setup at `rupertgermann/ai-image-aura@11e4fcfe5f7f359e32b516ab83d0f77053ac4da2` pinned `sd-server` to `leejet/stable-diffusion.cpp@88411ef1e0688ff2df1010aeeb5d92b2d8cea2be` (reported as `master-908-88411ef`). The configured `qwen-image-2.1` route used Qwen Image 2.1 Turbo Q8_0, and `flux-2-klein-4b` used FLUX.2 klein 4B Q8_0. [AURA server preset](https://github.com/rupertgermann/ai-image-aura/blob/11e4fcfe5f7f359e32b516ab83d0f77053ac4da2/scripts/qwen-sd-server.sh#L27-L39) · [Checkpoint arguments](https://github.com/rupertgermann/ai-image-aura/blob/11e4fcfe5f7f359e32b516ab83d0f77053ac4da2/scripts/qwen-sd-server.sh#L72-L88)

At that server revision, multipart `POST /v1/images/edits` decoded `mask` as grayscale, with white editing and black retaining the starting image. Convert Editor brush alpha to that grayscale coverage at the active target's dimensions. Send the target as the first `image[]` and keep it as the starting image for a masked edit. The `init_image: null` override in the reference-only request clears the starting image. [Server parser](https://github.com/leejet/stable-diffusion.cpp/blob/88411ef1e0688ff2df1010aeeb5d92b2d8cea2be/examples/server/routes_openai.cpp#L160-L215) · [AURA reference-only request at 11e4fcfe](https://github.com/rupertgermann/ai-image-aura/blob/11e4fcfe5f7f359e32b516ab83d0f77053ac4da2/src/image-workflow/LocalImageProvider.ts#L37-L54)

At that pin, `GET /sdcpp/v1/capabilities` exposed the `init_image` and `mask_image` feature flags. With the launcher's llama-swap v256, the model-specific capability path was `/upstream/<model>/sdcpp/v1/capabilities`. [sd-server capability schema](https://github.com/leejet/stable-diffusion.cpp/blob/88411ef1e0688ff2df1010aeeb5d92b2d8cea2be/examples/server/api.md#L415-L433) · [sd-server image flags](https://github.com/leejet/stable-diffusion.cpp/blob/88411ef1e0688ff2df1010aeeb5d92b2d8cea2be/examples/server/routes_sdcpp.cpp#L174-L177) · [llama-swap v256 upstream routing](https://github.com/mostlygeek/llama-swap/blob/6701d0d9d9dce7d698bcb6738ccacb75b0c27731/README.md#L44-L47)

On 2026-11-29, direct-server tests on both configured checkpoints showed that moving the white half of the mask moved the region with the greater RGB change. Both checkpoints still changed pixels on the black half. The pinned sampler preserves the starting image's latent in that region, then decodes the full image through the VAE. Exact pixel preservation in the rendered Editor result requires compositing the AI result with the original target using the painted coverage. Qwen base, llama-swap routing, and Editor save and replay required separate evidence. [Direct probe results in #214](https://github.com/rupertgermann/ai-image-aura/issues/214) · [Sampler blend](https://github.com/leejet/stable-diffusion.cpp/blob/88411ef1e0688ff2df1010aeeb5d92b2d8cea2be/src/pipeline/diffusion_engine.cpp#L2646-L2656) · [VAE decode](https://github.com/leejet/stable-diffusion.cpp/blob/88411ef1e0688ff2df1010aeeb5d92b2d8cea2be/src/pipeline/image.cpp#L603-L610)

## Isolated Editor verification prepared on 2026-11-29

In the test worktree, install dependencies with `npm ci --ignore-scripts` and Chromium with `npx playwright install chromium`. Playwright starts its own Vite server on loopback port 5183 with fresh browser storage. For the local test, start a dedicated llama-swap on another free loopback port. Point `SD_HOME` at a temporary install directory so `serve` writes a separate `llama-swap.yaml`. An existing pinned installation can supply read-only links to its weights and binaries. [Server launcher at 11e4fcfe](https://github.com/rupertgermann/ai-image-aura/blob/11e4fcfe5f7f359e32b516ab83d0f77053ac4da2/scripts/qwen-sd-server.sh#L184-L206)

```sh
aura_mask_sd_home="$(mktemp -d /tmp/aura-mask-sd.XXXXXX)"
ln -s "$HOME/sd-cpp/stable-diffusion.cpp" "$aura_mask_sd_home/stable-diffusion.cpp"
ln -s "$HOME/sd-cpp/models" "$aura_mask_sd_home/models"
ln -s "$HOME/sd-cpp/bin" "$aura_mask_sd_home/bin"
SD_HOME="$aura_mask_sd_home" SD_HOST=127.0.0.1 SD_PORT=12614 QWEN_VARIANT=turbo scripts/local-image-server.sh serve
```

In a second terminal in the same worktree, run the local cases against that proxy. For a separate OpenAI run, set `AURA_E2E_OPENAI_API_KEY_FILE` to a private credential file outside the worktree. The live cases use a synthetic image and send two requests per enabled model, one edit and one replay.

```sh
env -u AURA_E2E_OPENAI_API_KEY_FILE AURA_E2E_LOCAL_BASE_URL=http://127.0.0.1:12614 \
  npm run test:e2e -- e2e/editor-live-mask.spec.ts --output=/tmp/aura-mask-local-e2e

env -u AURA_E2E_LOCAL_BASE_URL AURA_E2E_OPENAI_API_KEY_FILE=/path/to/private/key-file \
  npm run test:e2e -- e2e/editor-live-mask.spec.ts --output=/tmp/aura-mask-openai-e2e
```

The acceptance flow paints part of the target, transforms it, saves a copy, reloads Archive and uses **Load in Editor** on the saved lineage before transforming again. Inspect the PNGs and pixel summaries for matching mask geometry, painted pixels that changed, pixel equality outside the painted area, and the original painted bitmap restored for replay. The direct-server evidence above predates these Editor checks. [Acceptance criteria in #214](https://github.com/rupertgermann/ai-image-aura/issues/214) · [Related isolated generation verification](generation-verification.md)

## Editor results recorded on 2026-11-29

In the #214 worktree based on `rupertgermann/ai-image-aura@11e4fcfe5f7f359e32b516ab83d0f77053ac4da2`, both isolated Chromium cases passed through llama-swap v256. Each initial edit and replay returned HTTP 200. The browser verified that the saved lineage restored the original painted bitmap, model, and prompt. Every multipart mask matched the brush coverage in grayscale, and every unpainted RGBA pixel stayed identical in each saved result.

| Local checkpoint | Fixture | Unpainted pixels unchanged per result | Painted pixels changed on edit / replay |
| --- | --- | ---: | ---: |
| Qwen Image 2.1 Turbo Q8_0 | 128 × 128 | 10,278 | 6,079 / 6,051 |
| FLUX.2 klein 4B Q8_0 | 256 × 256 | 49,865 | 15,653 / 15,627 |

On 2026-11-29, three targeted Chromium cases passed with stubbed provider responses. The local case verified replay on an offset selected layer and preserved the composition outside the mask. The GPT Image 2.6 Flare and Sunburst cases verified editable mask alpha in the initial and replayed requests. At that checkpoint, the OpenAI mask path allowed transparent replacement of selected-layer content, and live verification was pending a test credential. The live runs and shared overlay below superseded that status and behavior.

## Live OpenAI before and after on 2026-11-29

The baseline live GPT Image 2.6 Flare edit and replay saved successfully with byte-identical masks. The edit changed 622,211 of 1,009,792 pixels outside the mask, and the replay changed 1,009,790 of 1,009,792.

After Rupert requested exact hosted preservation, local and OpenAI masked transforms shared the clipped overlay, the guard against the Soft filter, and saved selected-layer IDs for replay. The live Flare edit and replay saved and reopened with byte-identical masks. Each changed zero of 1,009,792 pixels outside the mask. Inside the mask, the edit changed 38,784 pixels and the replay changed 38,783.

On 2026-12-10, the seven-model milestone repeated the live Qwen and FLUX.2 Editor mask replays. [Local image model verification](local-image-models.md).

On 2026-12-12, `rupertgermann/ai-image-aura@be3268d` superseded the silent unmasked replay path for [missing PNGs after recovery](archive-replay-audit.md#replay-and-recovery-on-2026-12-12). The earlier live runs exercised intact masks.
