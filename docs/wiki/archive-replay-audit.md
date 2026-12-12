# Archive recovery and replay audit

On 2026-12-12, [spec #256](https://github.com/rupertgermann/ai-image-aura/issues/256) grouped findings #236–255 from `rupertgermann/ai-image-aura@9a5d7be`. [PR #257](https://github.com/rupertgermann/ai-image-aura/pull/257) tracked integration through `rupertgermann/ai-image-aura@b2622ba`.

## Replay and recovery on 2026-12-12

- **Unsaved results.** Generate waited for restoration before deciding whether an Archive transfer needed confirmation, including for partly saved batches (#237, `rupertgermann/ai-image-aura@b97f81f`). A failed draft write left the prompt editable and showed a warning until saving resumed (#243, `rupertgermann/ai-image-aura@9cfa048`).
- **Original inputs.** Hosted generation reused the Local run asset format for [ordered references across overwrites and ZIP transfers](../../e2e/archive-download.spec.ts). An explicit zero meant no references. Unavailable inputs stopped replay before replacing the session (#238, `rupertgermann/ai-image-aura@23d04c7`). Incomplete ZIP imports kept a matching complete step (`rupertgermann/ai-image-aura@de38fa8`). The [OpenAI batch-size limitation](generation-lineage-batch-size.md) remained.
- **Missing masks.** A mask filename without its PNG blocked Transform until repaint or explicit consent (#240, `rupertgermann/ai-image-aura@be3268d`). In the [mocked Local replay](../../e2e/editor-local-mask-replay.spec.ts), a complete ZIP and a missing-mask ZIP after repaint each changed 856 painted pixels and zero outside. [Painted-mask history](editor-painted-masks.md)
- **Recovery conflicts.** Manifest recovery restored missing records and upgraded automatic placeholders. It reported existing image and lineage IDs separately from missing blobs (#239, `rupertgermann/ai-image-aura@5720c0b`).
- **Dimensions.** Generate kept Auto for replay. Archive measured Auto results and newly recovered images while preserving editable stack geometry (#236, `rupertgermann/ai-image-aura@3993f09`). At `rupertgermann/ai-image-aura@efb80ef`, [legacy recovery defaults](../../e2e/editor-dimensions.spec.ts) also triggered a size check on flat artwork. Only a marked placeholder qualified for automatic replacement.
- **ZIP assets.** Export named the image and layer on missing or unrecognized raster data (#241, `rupertgermann/ai-image-aura@6ad64f2`). File signatures superseded fixed PNG labels for recognized references and raster layers, including legacy JPEGs on import (#250, `rupertgermann/ai-image-aura@114e6be`). [Layer formats](editor-layer-types.md)

## Save and run outcomes on 2026-12-12

- Each retained AI edit contributed its cost once to a [single save step](../../e2e/editor-draft-provenance.spec.ts) (#246, `rupertgermann/ai-image-aura@e78649d`). After Archive and lineage writes succeeded, **Retry cleanup** removed only the saved draft revision. A failed write left the draft available for another save (#247, `rupertgermann/ai-image-aura@3fa1bab`).
- Overwrites read the latest favorite (#248, `rupertgermann/ai-image-aura@2bdefbb`). Successful deletion cleared matching drafts and blocked later overwrites (#242, `rupertgermann/ai-image-aura@7ff2987`). At `rupertgermann/ai-image-aura@ac61a75`, a per-image lock serialized saves, rollback, deletion and favorite changes across tabs.
- Settings treated malformed keys as unconfigured (#245, `rupertgermann/ai-image-aura@50b85e6`) and verified storage before reporting a key saved or removed (#244, `rupertgermann/ai-image-aura@c00d45f`).
- Single Shot and Autopilot released controls even if a notification failed (#249, `rupertgermann/ai-image-aura@42952b4`). Native Single Shot bounded individual requests while allowing slow responsive jobs. Stopping locally and receiving server confirmation were separate outcomes (#253, `rupertgermann/ai-image-aura@f2dc6ea`). [Earlier Local model runs](local-image-models.md)
- The lockfile refresh changed only cross-spawn, ws and nested minimatch. The comparison cleared all five identified advisories and reported no new ones (#251, `rupertgermann/ai-image-aura@fbc01f9`).

## Review corrections on 2026-12-12

- At `rupertgermann/ai-image-aura@81627eb`, a [batch read that failed twice](../../e2e/lineage-replay.spec.ts) blocked replacement until reload. Replay stopped trusting legacy reference positions, which could point to different artwork even with one history entry. ZIP export required the browser to decode raster layers. Restoring a newer draft excluded transforms already saved in another tab from pending charges.
- At `rupertgermann/ai-image-aura@0d638bf`, a copied layer kept the original transform identity for that cost check. For unsaved results, Generate restored the edited reference selection, including an empty selection, separately from the original batch inputs. Each Local model discovery request had a 30-second timeout.

## Integrated verification on 2026-12-12

At `rupertgermann/ai-image-aura@53c8a6e`, one isolated Chromium worker passed 155 cases without retries using mocked providers. Four live cases were skipped. A separate SQLite list/get comparison passed. Two Vitest cases failed because the controller fixture lacked the per-image writer.

Only the [controller fixture](../../src/app/useAppController.test.ts) changed between that run and `rupertgermann/ai-image-aura@b2622ba`. A clean installation, lint, typecheck, build and all 349 Vitest cases passed at the latter revision. The npm audit reported zero vulnerabilities. Vite warned about a 507.21 kB minified chunk. All 35 E2E files and all 11 build outputs matched the browser revision byte for byte.

## Focused verification on 2026-12-12

SQLite list and get shared one row conversion (#255, `rupertgermann/ai-image-aura@eda7b84`). Archive loaded assets on demand (#252, `rupertgermann/ai-image-aura@1718d66`). An early filter check passed despite 136 reads as cards left the grid. At `rupertgermann/ai-image-aura@5ae18cd`, the [300-image fixture](../../e2e/archive-loading.spec.ts) checked keys against visible cards. In Vite development at 1440 × 1000 with no active Editor image, Generate startup fell from 610 asset reads (74,998,212 characters) to zero in both repeats. Each run read 12 previews on opening Archive, zero assets while filtering and six for the selected export.

At `rupertgermann/ai-image-aura@44c4fe3`, new batches and Autopilot previews stopped duplicating payloads (#254). A temporary counter measured `generate_current_*` IndexedDB puts and serialized iteration metadata before Save to Archive. Batch writes fell from three to one (4,421 to 2,965 characters) and Autopilot from five to three (8,489 to 6,873). The [committed cases](../../e2e/generation-persistence.spec.ts) reproduce current and legacy replay. These counts predate separate draft reference writes. Repeating them requires separate instrumentation.

For controller startup changes, pair the [readiness fixture](../../src/app/useAppController.test.ts) at `rupertgermann/ai-image-aura@7bf7f54` with [deletion and stale-save checks](../../e2e/editor-deletion.spec.ts). After mixed-layer ZIP timeouts, the review recommended running heavy cases sequentially and retaining each trace with its revision. Use a disposable checkout with Node 26, synthetic data and mocked providers. Leave live-provider variables unset.

```sh
npm ci
npx playwright install chromium
out=$(mktemp -d)
npm test -- src/app/useAppController.test.ts
npm run test:e2e -- e2e/editor-deletion.spec.ts e2e/editor-draft-provenance.spec.ts e2e/settings-credentials.spec.ts e2e/settings-removal.spec.ts --output="$out/state"
npm run test:e2e -- e2e/editor-import-mask.spec.ts e2e/editor-local-mask-replay.spec.ts -g 'manifest-only replay|a saved Local mask' --output="$out/mask"
npm run test:e2e -- e2e/archive-loading.spec.ts -g '300 archived' --repeat-each=2 --output="$out/reads"
npm run test:e2e -- e2e/generation-persistence.spec.ts --output="$out/storage"
npm run test:e2e -- e2e/editor-layer-types.spec.ts -g 'keeps mixed layers editable' --output="$out/layers"
```
