# Engineering history

For the current app, see the [image and reasoning models](../../README.md#supported-models), [local setup and examples](../local-image-server.md#local-model-controls), [Editor guide](../../README.md#editor) and [workflow states](../state-machines.md). The entries below describe the versions tested on each date.

## Generation and providers

- [Generation simplification](generation-simplification.md) — baseline, approved scope and local provider/control/controller integration through `d5be3c1`, recorded on 2026-11-09.
- [Isolated generation verification](generation-verification.md) — baseline and final 44-scenario/11-checkpoint evidence, artifact pointers, repeatable commands and isolated mocked-provider limits recorded on 2026-11-09.
- [OpenAI lineage batch size](generation-lineage-batch-size.md) — pre-existing per-image lineage serialization limitation, distinguished from request/session controls on 2026-11-09.
- [Local image model milestone](local-image-models.md) — seven opt-in presets, saved requests, and isolated verification recorded on 2026-12-10.
- [Local model acceptance](local-image-models.md#local-model-acceptance-on-2026-12-17) covers the eight standard routes, the MiniMax opt-in and deferred runtime tests.
- [Local model updates](local-image-models.md#local-model-updates-through-2026-12-16) cover installation, capabilities, sampling steps, output dimensions and GPU screening.

## Editor

- [Editor painted masks](editor-painted-masks.md) — local provider contract, checkpoint evidence and isolated Editor verification recorded on 2026-11-29.
- [Editor layer effects](editor-layer-effects.md) — effect order, editable saves and isolated Archive ZIP verification recorded on 2026-11-29.
- [Editor text, shape, and SVG layers](editor-layer-types.md) covers the shared renderer, v1 and v2 Archive formats, and isolated verification recorded on 2026-12-10.

## Archive and recovery

- [Archive integrity checks and recovery ZIP](../../README.md#protecting-a-local-archive) explain how to preserve readable assets when SQLite fails.
- [Archive recovery and replay audit](archive-replay-audit.md) — saved inputs, cross-tab drafts, ZIP transfers, storage measurements and [integrated verification](archive-replay-audit.md#integrated-verification-on-2026-12-12) from 2026-12-12.
