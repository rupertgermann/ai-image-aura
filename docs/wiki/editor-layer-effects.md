# Editor layer effects

## Baseline and design recorded on 2026-11-29

At `rupertgermann/ai-image-aura@7e37dae8704b6c76a07a7114463bd0cd1ebcb796`, adjustments targeted the composition and ran after blending its layers. The save path kept an editable stack when it contained a non-base layer. Issue #213 called for independent layer effects, undo and redo, persistence through save and ZIP restore, and a flattened export that matches the preview. [Baseline render order](https://github.com/rupertgermann/ai-image-aura/blob/7e37dae8704b6c76a07a7114463bd0cd1ebcb796/src/editor/renderLayerStack.ts#L22-L48) · [Baseline save condition](https://github.com/rupertgermann/ai-image-aura/blob/7e37dae8704b6c76a07a7114463bd0cd1ebcb796/src/editor/layers.ts#L108-L110) · [Issue #213](https://github.com/rupertgermann/ai-image-aura/issues/213)

The #213 worktree adds an **Effect target** menu for **Composition** or **Selected layer**. Brightness, contrast, saturation, filter presets and reset use that target. Each layer can carry its own optional adjustments, with changes tracked in Editor undo and redo. The renderer applies each layer's effects before compositing it with the other layers, then applies the composition effects to the result. The preview renders at the artwork's pixel dimensions before scaling it to fit the Editor. [Editor controls](../../src/views/EditorView.tsx) · [Editor history and target state](../../src/editor/useEditorSession.ts) · [Preview](../../src/editor/EditorCanvas.tsx) · [Rendering](../../src/editor/renderLayerStack.ts)

The save path stores a flattened PNG for Archive and download. It retains the original layer assets and both scopes of adjustments for an editable stack. A base-only image with a layer effect therefore keeps its original base asset, so resetting the effect after reopening recovers the source appearance. A base-only image with composition effects alone follows the existing flattened save path. The ZIP manifest carries optional per-layer adjustments alongside the assets. Older manifests can omit the field. [Save context](../../src/editor/useEditorController.ts) · [Editable stack condition](../../src/editor/layers.ts) · [ZIP manifest parser](../../src/archive/ArchiveManifest.ts)

## Isolated verification recorded on 2026-11-29

The two-layer browser scenario applies an adjustment and a filter to an uploaded layer, checks that the base keeps its appearance, and exercises undo and redo. It then gives the base its own settings, applies composition effects, saves, reloads, and compares the Archive PNG with the Editor preview. The Archive UI offers ZIP download only, so the test restores that download by calling `importArchiveZip` directly in a fresh browser context. It opens the restored image through Archive and checks the controls and pixels again. A second scenario checks that a base-only layer effect stays editable after save and reopen and compares the fitted preview against the scaled PNG for both **Soft** blur and 200% brightness on one-pixel stripes. [Chromium scenarios](../../e2e/editor-layer-effects.spec.ts) · [Archive importer](../../src/archive/ArchiveTransfer.ts)

In the baseline checkout, the two-layer scenario reached the Editor and failed at the first check for the **Effect target** menu.

Both focused Chromium scenarios passed in the #213 worktree on 2026-11-29.

- Every RGBA channel matched between the 1024 × 1024 two-layer preview and the flattened PNG. The ZIP imported one image with no missing assets, and the reopened image retained both layers' effects and the composition effects. The test writes `export-pixel-comparison.json`, `archive-layer-effects.zip`, and `restored-editor.png`.
- At 512 × 512, the maximum RGBA channel difference was zero across the 16 sampled pixels in each profile. The comparisons use the fitted preview and the flattened PNG scaled to the same size. The test writes `soft-edge-profile.json` and `brightness-stripes-profile.json`.

Run the scenarios inside a dedicated checkout with its own dependencies and installed Chromium. Playwright starts a loopback Vite server and refuses to reuse an existing server. The scenarios use fresh browser storage and synthetic images with a stubbed Generate response.

```sh
npm ci --ignore-scripts
npx playwright install chromium
npm run test:e2e -- e2e/editor-layer-effects.spec.ts --output=/tmp/aura-layer-effects-e2e
```

The 2026-12-10 entry for #234 records how editable text, shapes, and SVG artwork reused this effect order. [Editor text, shape, and SVG layers](editor-layer-types.md)

On 2026-12-12, `rupertgermann/ai-image-aura@3993f09` added [B&W save checks](../../e2e/editor-dimensions.spec.ts) for [Auto and recovered images](archive-replay-audit.md#replay-and-recovery-on-2026-12-12) with landscape dimensions.
