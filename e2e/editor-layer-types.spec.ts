import { readFile, writeFile } from 'node:fs/promises';
import { expect, test, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import JSZip from 'jszip';
import { parseArchiveManifest } from '../src/archive/ArchiveManifest';
import type { ArchiveLayer } from '../src/db/types';

const artwork = 'Mixed layer artwork';
const imageId = 'mixed-layer-artwork';
const canvasSize = 512;
const viewport = { width: 1560, height: 1180 };
const svgName = 'editable-layer.svg';
const svgFixture = new URL('./fixtures/editable-layer.svg', import.meta.url);
// The c50a839 exporter generated this fixture with two synthetic raster layers.
const legacyFixture = new URL('./fixtures/raster-layer-v1.zip', import.meta.url);
const legacyArtwork = 'Legacy raster artwork';
const missingBaseArtwork = 'Artwork with a missing base asset';
const legacyId = 'legacy-raster-only';
const manifestFile = 'archive-manifest.json';

const invalidSvg = [
    {
        name: 'malformed.svg',
        source: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect></svg>',
        error: /malformed svg source/i,
    },
    {
        name: 'external.svg',
        source: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="url(https://fixture.invalid/paint.svg)"/></svg>',
        error: /svg references must use an in-document fragment/i,
    },
    {
        name: 'external-style.svg',
        source: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><style>.artwork { fill: url(https://fixture.invalid/paint.svg); }</style><rect class="artwork" width="32" height="32"/></svg>',
        error: /svg references must use an in-document fragment/i,
    },
];

const archiveText = { text: 'Brume', font: 'monospace', fontSize: 28, color: '#f5edd8' };
const archiveRectangle = { width: 120, height: 68, fill: '#f89748', stroke: '#652b16', strokeWidth: 7 };
const archiveEllipse = { width: 124, height: 58, fill: '#aaddbd', stroke: '#146148', strokeWidth: 5 };
const restoredRectangleFill = '#e86d4f';
const restoredEllipseStroke = '#2440a0';

function editorCanvas(page: Page) {
    return page.locator('.editor-stage canvas').first();
}

function layerNames(page: Page) {
    return page.locator('.layer-list .layer-name > span');
}

function layerRow(page: Page, name: string) {
    return page.getByRole('button', { name: name === 'Base' ? 'Base Base' : `${name} 100%`, exact: true });
}

function field(page: Page, name: string) {
    return page.getByLabel(name, { exact: true });
}

function editorButton(page: Page, name: string) {
    return page.getByRole('button', { name, exact: true });
}

async function selectLayer(page: Page, name: string) {
    await layerRow(page, name).click();
    await expect(layerRow(page, name)).toHaveAttribute('aria-pressed', 'true');
}

async function editField(page: Page, name: string, value: string | number) {
    await field(page, name).fill(String(value));
    await field(page, name).blur();
    await expect(field(page, name)).toHaveValue(String(value));
}

async function editShape(page: Page, name: string, style: typeof archiveRectangle) {
    await selectLayer(page, name);
    await editField(page, 'Width', style.width);
    await editField(page, 'Height', style.height);
    await editField(page, 'Fill color', style.fill);
    await editField(page, 'Stroke color', style.stroke);
    await editField(page, 'Stroke width', style.strokeWidth);
}

async function verifyPropertyHistory(page: Page, name: string, value: string) {
    const previous = await field(page, name).inputValue();
    await editField(page, name, value);
    await editorButton(page, 'Undo').click();
    await expect(field(page, name)).toHaveValue(previous);
    await editorButton(page, 'Redo').click();
    await expect(field(page, name)).toHaveValue(value);
}

async function blockExternalRequests(context: BrowserContext, baseURL: string | undefined) {
    const fixtureRequests: string[] = [];
    await context.route('**/*', (route) => {
        const url = new URL(route.request().url());
        if (['http:', 'https:'].includes(url.protocol) && url.origin !== baseURL) {
            if (url.hostname === 'fixture.invalid') fixtureRequests.push(url.href);
            return route.abort();
        }
        return route.continue();
    });
    return fixtureRequests;
}

async function openArtwork(page: Page, title = artwork) {
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Archive', exact: true }).click();
    await editorButton(page, `Open image: ${title}`).click();
    await page.getByRole('dialog', { name: 'Image details' }).getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(editorButton(page, 'Save as copy')).toBeEnabled();
}

async function seedArtwork(page: Page) {
    await page.goto('/');
    await page.evaluate(async ({ imageId, artwork, canvasSize }) => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = canvasSize;
        const drawing = canvas.getContext('2d');
        if (!drawing) throw new Error('Canvas unavailable');
        drawing.fillStyle = '#21334b';
        drawing.fillRect(0, 0, canvasSize, canvasSize);
        const storePath = '/src/archive/ArchiveStore.ts';
        const { archiveStore }: typeof import('../src/archive/ArchiveStore') = await import(storePath);
        await archiveStore.save({
            id: imageId, prompt: artwork, url: canvas.toDataURL(), timestamp: '2026-12-10T00:00:00.000Z',
            width: canvasSize, height: canvasSize, quality: 'medium', aspectRatio: `${canvasSize}x${canvasSize}`, background: 'auto',
        });
    }, { imageId, artwork, canvasSize });
    await page.reload();
    await openArtwork(page);
}

async function readDraft(page: Page) {
    return page.evaluate(async (id) => {
        const path = '/src/editor/editorDraftStorage.ts';
        const { loadEditorDraft }: typeof import('../src/editor/editorDraftStorage') = await import(path);
        return loadEditorDraft(id);
    }, imageId);
}

async function readLayers(page: Page) {
    return (await readDraft(page))?.layerStack.layers ?? [];
}

async function readLayer(page: Page, name: string) {
    const layer = (await readLayers(page)).find((candidate) => candidate.name === name);
    if (!layer) throw new Error(`Layer missing from the saved draft: ${name}`);
    return layer;
}

async function readArchive(page: Page) {
    return page.evaluate(async () => {
        const archivePath = '/src/archive/ArchiveStore.ts';
        const lineagePath = '/src/lineage/LineageStore.ts';
        const { archiveStore }: typeof import('../src/archive/ArchiveStore') = await import(archivePath);
        const { lineageStore }: typeof import('../src/lineage/LineageStore') = await import(lineagePath);
        const images = await archiveStore.list();
        const steps = await Promise.all(images.map((image) => lineageStore.getByArchiveImageId(image.id)));
        return { images, steps };
    });
}

type Point = [x: number, y: number];

async function dragOnCanvas(page: Page, points: (scale: number) => [Point, Point]) {
    const canvas = editorCanvas(page);
    await canvas.scrollIntoViewIfNeeded();
    const bounds = await canvas.boundingBox();
    if (!bounds) throw new Error('Editor canvas unavailable');
    const scale = bounds.width / canvasSize;
    const [[fromX, fromY], [toX, toY]] = points(scale);
    await page.mouse.move(bounds.x + fromX * scale, bounds.y + fromY * scale);
    await page.mouse.down();
    await page.mouse.move(bounds.x + toX * scale, bounds.y + toY * scale, { steps: 10 });
    await page.mouse.up();
}

async function dragLayerTo(page: Page, name: string, [x, y]: Point) {
    const layer = await readLayer(page, name);
    const halfWidth = layer.width / 2;
    const halfHeight = layer.height / 2;
    await dragOnCanvas(page, () => [[layer.x + halfWidth, layer.y + halfHeight], [x + halfWidth, y + halfHeight]]);
    await expect.poll(async () => {
        const moved = await readLayer(page, name);
        return Math.max(Math.abs(moved.x - x), Math.abs(moved.y - y));
    }).toBeLessThan(2);
}

async function rotateLayer(page: Page, name: string) {
    const { x, y, width, height } = await readLayer(page, name);
    const centerX = x + width / 2;
    const centerY = y + height / 2;
    // The rotation handle starts 50 screen pixels above the layer.
    await dragOnCanvas(page, (scale) => [[centerX, y - 50 / scale], [centerX + height / 2 + 50 / scale, centerY]]);
    await expect.poll(async () => Math.abs((await readLayer(page, name)).rotation)).toBeCloseTo(90, 0);
}

async function resizeLayer(page: Page, name: string, targetWidth: number) {
    const { x, y, width, height } = await readLayer(page, name);
    await dragOnCanvas(page, () => [[x + width, y + height], [x + targetWidth, y + height * targetWidth / width]]);
    await expect.poll(async () => Math.abs((await readLayer(page, name)).width - targetWidth)).toBeLessThan(2);
    return readLayer(page, name);
}

async function importSvg(page: Page) {
    await field(page, 'Add image layers').setInputFiles({
        name: svgName, mimeType: 'image/svg+xml', buffer: await readFile(svgFixture),
    });
    await expect(layerRow(page, svgName)).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await readLayers(page)).at(-1)?.kind).toBe('svg');
    // Wait for the newly selected artwork and its handles to become ready.
    await expect(editorButton(page, 'Save as copy')).toBeEnabled();
}

async function saveArtwork(page: Page) {
    await editorButton(page, 'Save changes').click();
    await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
    await page.reload();
}

async function downloadArchiveZip(page: Page, path: string, title = artwork) {
    await editorButton(page, `Select image: ${title}`).click();
    const download = page.waitForEvent('download');
    await editorButton(page, 'Download as ZIP').click();
    await (await download).saveAs(path);
    return readFile(path);
}

async function importArchive(page: Page, bytes: Uint8Array) {
    return page.evaluate(async (bytes) => {
        const transferPath = '/src/archive/ArchiveTransfer.ts';
        const archivePath = '/src/archive/ArchiveStore.ts';
        const lineagePath = '/src/lineage/LineageStore.ts';
        const { importArchiveZip }: typeof import('../src/archive/ArchiveTransfer') = await import(transferPath);
        const { archiveStore }: typeof import('../src/archive/ArchiveStore') = await import(archivePath);
        const { lineageStore }: typeof import('../src/lineage/LineageStore') = await import(lineagePath);
        return importArchiveZip(new Uint8Array(bytes), { archiveStore, lineageStore });
    }, Array.from(bytes));
}

async function readManifest(zip: JSZip): Promise<unknown> {
    const file = zip.file(manifestFile);
    if (!file) throw new Error('Archive ZIP manifest missing');
    return JSON.parse(await file.async('text'));
}

async function previewPng(page: Page) {
    const base64 = await editorCanvas(page).evaluate((element) => {
        if (!(element instanceof HTMLCanvasElement)) throw new Error('Editor canvas unavailable');
        return element.toDataURL('image/png').split(',')[1];
    });
    return Buffer.from(base64, 'base64');
}

type Bounds = Pick<ArchiveLayer, 'x' | 'y' | 'width' | 'height'>;

async function inspectPixels(page: Page, png: Buffer, bounds: Bounds, options: { comparison?: Buffer; palette?: string[] } = {}) {
    return page.evaluate(async ({ preview, bounds, comparison, palette }) => {
        async function decode(base64: string) {
            const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
            const canvas = document.createElement('canvas');
            canvas.width = image.width;
            canvas.height = image.height;
            const drawing = canvas.getContext('2d');
            if (!drawing) throw new Error('Canvas unavailable');
            drawing.drawImage(image, 0, 0);
            image.close();
            return drawing.getImageData(0, 0, canvas.width, canvas.height);
        }

        const image = await decode(preview);
        // The known bar centers are relative to the fixture's 32-unit viewBox.
        const centers = [7.5, 10.5, 13.5, 16.5, 19.5, 22.5];
        const sampleRow = Math.floor(bounds.y + bounds.height / 2);
        const redAt = (x: number, y = 16) => {
            const column = Math.floor(bounds.x + x * bounds.width / 32);
            const row = Math.floor(bounds.y + y * bounds.height / 32);
            return image.data[(row * image.width + column) * 4];
        };
        const bars = centers.map((x) => [-0.125, 0, 0.125].map((offset) => redAt(x + offset)));
        const gaps = centers.map((x) => [-0.55, 0.55].map((offset) => redAt(x + offset)));
        const gradientRed = [redAt(3, 2), redAt(29, 2)];
        const clippedRed = redAt(18, 31.5);
        const colors = new Map(palette.map((hex) => [Number.parseInt(hex.slice(1), 16), 0]));
        if (colors.size) {
            for (let i = 0; i < image.data.length; i += 4) {
                const color = (image.data[i] << 16) | (image.data[i + 1] << 8) | image.data[i + 2];
                const hits = colors.get(color);
                if (hits !== undefined && image.data[i + 3] === 255) colors.set(color, hits + 1);
            }
        }
        let maxChannelDelta = 0;
        if (comparison) {
            const other = await decode(comparison);
            if (other.width !== image.width || other.height !== image.height) throw new Error('Preview and export dimensions differ');
            for (let i = 0; i < image.data.length; i++) {
                maxChannelDelta = Math.max(maxChannelDelta, Math.abs(image.data[i] - other.data[i]));
            }
        }
        const paletteHits = Object.fromEntries(palette.map((hex) => [hex, colors.get(Number.parseInt(hex.slice(1), 16)) ?? 0]));
        return { width: image.width, height: image.height, sampleRow, bars, gaps, gradientRed, clippedRed, paletteHits, maxChannelDelta };
    }, { preview: png.toString('base64'), bounds, comparison: options.comparison?.toString('base64'), palette: options.palette ?? [] });
}

async function verifyArtworkPixels(page: Page, svg: ArchiveLayer, testInfo: TestInfo, phase: 'reopened' | 'zip-restored') {
    const bounds = { x: svg.x, y: svg.y, width: svg.width, height: svg.height };
    const palette = phase === 'reopened'
        ? [archiveText.color, archiveRectangle.fill, archiveRectangle.stroke, archiveEllipse.fill, archiveEllipse.stroke]
        : [archiveText.color, restoredRectangleFill, archiveRectangle.stroke, archiveEllipse.fill, restoredEllipseStroke];
    await expect.poll(async () => {
        const { bars, gaps, gradientRed, clippedRed, paletteHits } = await inspectPixels(page, await previewPng(page), bounds, { palette });
        return {
            sharpBars: Math.max(...bars.flat()) <= 24,
            whiteGaps: Math.min(...gaps.flat()) >= 240,
            styledGradient: gradientRed[1] - gradientRed[0] > 120,
            styledClip: clippedRed === 33,
            layerColors: Object.values(paletteHits).every((count) => count > 10),
        };
    }).toEqual({ sharpBars: true, whiteGaps: true, styledGradient: true, styledClip: true, layerColors: true });
    const preview = await previewPng(page);
    await writeFile(testInfo.outputPath(`${phase}-editor-preview.png`), preview);
    await saveArtwork(page);
    await editorButton(page, `Open image: ${artwork}`).click();
    const details = page.getByRole('dialog', { name: 'Image details' });
    const pngDownload = page.waitForEvent('download');
    await details.getByRole('button', { name: 'Download', exact: true }).click();
    const pngPath = testInfo.outputPath(`${phase}-flattened-export.png`);
    await (await pngDownload).saveAs(pngPath);
    const pixels = await inspectPixels(page, await readFile(pngPath), bounds, { comparison: preview, palette });
    await writeFile(testInfo.outputPath(`${phase}-export-pixel-comparison.json`), JSON.stringify({ bounds, ...pixels }, null, 2));
    expect(pixels).toMatchObject({ width: canvasSize, height: canvasSize });
    expect(pixels.maxChannelDelta).toBeLessThanOrEqual(2);
    await page.keyboard.press('Escape');
}

test.use({ viewport, serviceWorkers: 'block' });

test('keeps mixed layers editable across draft, Archive, and a fresh ZIP restore', async ({ context, page, browser, baseURL }, testInfo) => {
    test.setTimeout(60_000);
    const requests = await blockExternalRequests(context, baseURL);
    await seedArtwork(page);

    await test.step('Add text, both shapes, and SVG; edit, transform, reorder and replay history', async () => {
        await editorButton(page, 'Add text layer').click();
        await selectLayer(page, 'Text');
        await verifyPropertyHistory(page, 'Text content', 'Nuit');
        await field(page, 'Text content').press('ControlOrMeta+a');
        await field(page, 'Text content').press('ArrowLeft');
        await field(page, 'Text content').press('ArrowRight');
        await field(page, 'Text content').press('1');
        await expect(field(page, 'Text content')).toHaveValue('N1uit');
        await field(page, 'Text content').blur();
        await field(page, 'Font').selectOption({ label: 'Serif' });
        await editField(page, 'Font size', 24);
        await editField(page, 'Text color', '#ffffff');
        const text = await readLayer(page, 'Text');
        expect(text.kind).toBe('text');
        await dragLayerTo(page, 'Text', [28, 65]);
        await resizeLayer(page, 'Text', text.width + 22);
        await expect.poll(async () => Number(await field(page, 'Font size').inputValue())).toBeGreaterThan(24);
        await rotateLayer(page, 'Text');
        await editorButton(page, 'Undo').click();
        await expect.poll(async () => (await readLayer(page, 'Text')).rotation).toBe(0);
        await editorButton(page, 'Undo').click();
        await expect(field(page, 'Font size')).toHaveValue('24');
        await editorButton(page, 'Redo').click();
        await expect.poll(async () => Number(await field(page, 'Font size').inputValue())).toBeGreaterThan(24);

        await editorButton(page, 'Add rectangle').click();
        await selectLayer(page, 'Rectangle');
        await verifyPropertyHistory(page, 'Fill color', '#e67138');
        await editField(page, 'Width', 100);
        await editField(page, 'Height', 62);
        await dragLayerTo(page, 'Rectangle', [35, 405]);
        await rotateLayer(page, 'Rectangle');

        await editorButton(page, 'Add ellipse').click();
        await selectLayer(page, 'Ellipse');
        await verifyPropertyHistory(page, 'Stroke width', '4');
        await editField(page, 'Width', 110);
        await editField(page, 'Height', 68);
        await dragLayerTo(page, 'Ellipse', [335, 65]);
        await rotateLayer(page, 'Ellipse');

        await importSvg(page);
        const imported = await readLayer(page, svgName);
        await rotateLayer(page, svgName);
        await editorButton(page, 'Undo').click();
        await expect.poll(async () => (await readLayer(page, svgName)).rotation).toBe(0);
        await resizeLayer(page, svgName, 32);
        await editorButton(page, 'Undo').click();
        await expect.poll(async () => (await readLayer(page, svgName)).width).toBe(imported.width);
        await editorButton(page, 'Redo').click();
        await expect.poll(async () => Math.abs((await readLayer(page, svgName)).width - 32)).toBeLessThan(2);

        for (const name of ['Text', 'Rectangle', 'Ellipse', svgName]) {
            await editorButton(page, `Hide ${name}`).click();
            await expect(editorButton(page, `Show ${name}`)).toBeVisible();
            await expect.poll(async () => (await readLayer(page, name)).visible).toBe(false);
            await editorButton(page, `Show ${name}`).click();
            await expect.poll(async () => (await readLayer(page, name)).visible).toBe(true);
        }

        const order = [svgName, 'Ellipse', 'Rectangle', 'Text', 'Base'];
        await expect(layerNames(page)).toHaveText(order);
        for (const [name, expected] of [
            ['Text', [svgName, 'Ellipse', 'Text', 'Rectangle', 'Base']],
            ['Rectangle', order],
            ['Ellipse', ['Ellipse', svgName, 'Rectangle', 'Text', 'Base']],
            [svgName, order],
        ] satisfies Array<[string, string[]]>) {
            await selectLayer(page, name);
            await page.getByTitle('Move layer up', { exact: true }).click();
            await expect(layerNames(page)).toHaveText(expected);
        }
    });

    await test.step('Reload the unsaved draft and edit every restored layer', async () => {
        await page.reload();
        await expect(layerNames(page)).toHaveText([svgName, 'Ellipse', 'Rectangle', 'Text', 'Base']);
        await selectLayer(page, 'Text');
        await expect(field(page, 'Text content')).toHaveValue('N1uit');
        await expect(field(page, 'Font')).toHaveValue('serif');
        await editField(page, 'Text content', 'Aube');
        await selectLayer(page, 'Rectangle');
        await expect(field(page, 'Fill color')).toHaveValue('#e67138');
        await editField(page, 'Fill color', '#ed723d');
        await selectLayer(page, 'Ellipse');
        await expect(field(page, 'Stroke width')).toHaveValue('4');
        await editField(page, 'Stroke width', 6);

        await selectLayer(page, svgName);
        const before = await readLayer(page, svgName);
        await page.keyboard.press('Shift+ArrowRight');
        await expect.poll(async () => (await readLayer(page, svgName)).x).toBeCloseTo(before.x + 10);
        const small = await readLayer(page, svgName);
        await expect(editorButton(page, 'Save changes')).toBeEnabled();
        // The half-unit bars cannot resolve to a solid black core at this scale.
        await expect.poll(async () => {
            const { gaps } = await inspectPixels(page, await previewPng(page), small);
            return Math.max(...gaps.flat());
        }).toBeGreaterThan(180);
        const tinyPreview = await previewPng(page);
        const tinyPixels = await inspectPixels(page, tinyPreview, small);
        expect(Math.min(...tinyPixels.bars.flat())).toBeGreaterThan(60);
        await writeFile(testInfo.outputPath('small-svg-preview.png'), tinyPreview);
        await writeFile(testInfo.outputPath('small-svg-pixel-profile.json'), JSON.stringify(tinyPixels, null, 2));
        await saveArtwork(page);
    });

    await test.step('Reopen from Archive, edit properties, and enlarge the small SVG', async () => {
        await openArtwork(page);
        await selectLayer(page, 'Text');
        await expect(field(page, 'Text content')).toHaveValue('Aube');
        await editField(page, 'Text content', archiveText.text);
        await field(page, 'Font').selectOption(archiveText.font);
        await editField(page, 'Font size', archiveText.fontSize);
        await editField(page, 'Text color', archiveText.color);
        await editShape(page, 'Rectangle', archiveRectangle);
        await editShape(page, 'Ellipse', archiveEllipse);
        await selectLayer(page, svgName);
        await expect.poll(async () => Math.abs((await readLayer(page, svgName)).width - 32)).toBeLessThan(2);
        const enlarged = await resizeLayer(page, svgName, 290);
        await verifyArtworkPixels(page, enlarged, testInfo, 'reopened');
    });

    const zipBytes = await downloadArchiveZip(page, testInfo.outputPath('restored-archive.zip'));
    const zip = await JSZip.loadAsync(zipBytes);
    const manifest = await readManifest(zip);
    expect(manifest).toMatchObject({
        version: 2,
        images: [{
            id: imageId,
            layerStack: { layers: [
                { kind: 'base' },
                { kind: 'text', ...archiveText },
                { kind: 'shape', shape: 'rectangle', ...archiveRectangle },
                { kind: 'shape', shape: 'ellipse', ...archiveEllipse },
                { kind: 'svg', name: svgName },
            ] },
        }],
    });
    const [exportedImage] = parseArchiveManifest(manifest).images;
    const svgEntries = zip.file(/\.svg$/);
    expect(svgEntries).toHaveLength(1);
    expect(zip.file(/\.png$/)).toHaveLength(2);
    expect(await svgEntries[0].async('nodebuffer')).toEqual(await readFile(svgFixture));

    const restoredContext = await browser.newContext({ baseURL, viewport, serviceWorkers: 'block' });
    const restoredRequests = await blockExternalRequests(restoredContext, baseURL);
    try {
        const restored = await restoredContext.newPage();
        await restored.goto('/');
        await expect(importArchive(restored, zipBytes)).resolves.toMatchObject({
            importedImageIds: [imageId], missingAssetFiles: [],
        });
        await restored.reload();

        await test.step('Open the ZIP restore, edit each layer, and enlarge the SVG again', async () => {
            await openArtwork(restored);
            await selectLayer(restored, 'Text');
            await expect(field(restored, 'Text content')).toHaveValue(archiveText.text);
            await expect(field(restored, 'Font')).toHaveValue(archiveText.font);
            await expect(field(restored, 'Font size')).toHaveValue(String(archiveText.fontSize));
            await expect(field(restored, 'Text color')).toHaveValue(archiveText.color);
            await editField(restored, 'Text content', 'Éclat');
            await selectLayer(restored, 'Rectangle');
            await expect(field(restored, 'Fill color')).toHaveValue(archiveRectangle.fill);
            await editField(restored, 'Fill color', restoredRectangleFill);
            await selectLayer(restored, 'Ellipse');
            await expect(field(restored, 'Stroke color')).toHaveValue(archiveEllipse.stroke);
            await editField(restored, 'Stroke color', restoredEllipseStroke);
            await selectLayer(restored, svgName);
            await expect.poll(async () => Math.abs((await readLayer(restored, svgName)).width - 290)).toBeLessThan(2);
            const larger = await resizeLayer(restored, svgName, 380);
            expect(larger).toMatchObject({ kind: 'svg', svgSource: await readFile(svgFixture, 'utf8') });
            await restored.screenshot({ path: testInfo.outputPath('restored-editor.png'), fullPage: true });
            await verifyArtworkPixels(restored, larger, testInfo, 'zip-restored');
        });

        await test.step('Reject invalid SVG sources and oversized layers before writing any ZIP images', async () => {
            const saved = await readArchive(restored);
            const legacyZip = await JSZip.loadAsync(await readFile(legacyFixture));
            const legacyManifest = parseArchiveManifest(await readManifest(legacyZip));
            for (const png of legacyZip.file(/\.png$/)) zip.file(png.name, await png.async('uint8array'));
            zip.file(manifestFile, JSON.stringify({ version: 2, images: [...legacyManifest.images, exportedImage] }));

            for (const { source, error } of invalidSvg) {
                zip.file(svgEntries[0].name, source);
                const rejectedZip = await zip.generateAsync({ type: 'uint8array' });
                await expect(importArchive(restored, rejectedZip)).rejects.toThrow(error);
                expect(await readArchive(restored)).toEqual(saved);
            }

            const { layerStack } = exportedImage;
            if (!layerStack) throw new Error('Expected editable stack in the exported archive');
            zip.file(svgEntries[0].name, await readFile(svgFixture));
            const layers = layerStack.layers.map((layer) => layer.kind === 'svg'
                ? { ...layer, width: 5000, height: 5000 }
                : layer);
            zip.file(manifestFile, JSON.stringify({
                version: 2,
                images: [...legacyManifest.images, { ...exportedImage, layerStack: { ...layerStack, layers } }],
            }));
            const oversizedZip = await zip.generateAsync({ type: 'uint8array' });
            await expect(importArchive(restored, oversizedZip)).rejects.toThrow(/supported layer size/i);
            expect(await readArchive(restored)).toEqual(saved);
        });

        await test.step('Keep the flattened artwork as the Editor base when the ZIP base asset is missing', async () => {
            const id = 'missing-base-archive-artwork';
            const partialZip = await JSZip.loadAsync(zipBytes);
            const base = exportedImage.layerStack?.layers.find((layer) => layer.kind === 'base');
            const svg = exportedImage.layerStack?.layers.find((layer) => layer.kind === 'svg');
            const png = exportedImage.imageFileName && partialZip.file(exportedImage.imageFileName);
            if (!base || !('assetFileName' in base) || !svg || !png) {
                throw new Error('Expected editable stack and flattened PNG in the exported archive');
            }

            partialZip.remove(base.assetFileName);
            partialZip.remove('lineage-manifest.json');
            partialZip.file(manifestFile, JSON.stringify({ version: 2, images: [{ ...exportedImage, id, prompt: missingBaseArtwork }] }));
            await expect(importArchive(restored, await partialZip.generateAsync({ type: 'uint8array' }))).resolves.toMatchObject({
                importedImageIds: [id], missingAssetFiles: [base.assetFileName],
            });
            await restored.reload();
            await openArtwork(restored, missingBaseArtwork);
            await expect(layerNames(restored)).toHaveText(['Base']);
            const flattened = await png.async('nodebuffer');
            await expect.poll(async () => {
                const { maxChannelDelta } = await inspectPixels(restored, await previewPng(restored), svg, { comparison: flattened });
                return maxChannelDelta;
            }).toBe(0);
        });

        await test.step('Restore a selection-only draft without marking the artwork changed', async () => {
            await openArtwork(restored);
            await selectLayer(restored, 'Text');
            await expect(editorButton(restored, 'Save changes')).toBeDisabled();
            await expect.poll(async () => {
                const draft = await readDraft(restored);
                return draft?.layerStack.layers.find((layer) => layer.id === draft.primarySelectedLayerId)?.name;
            }).toBe('Text');

            await openArtwork(restored, missingBaseArtwork);
            await expect(layerNames(restored)).toHaveText(['Base']);
            await openArtwork(restored);
            await expect(layerRow(restored, 'Text')).toHaveAttribute('aria-pressed', 'true');
            await expect(editorButton(restored, 'Save changes')).toBeDisabled();
        });
    } finally {
        await restoredContext.close();
    }

    expect(requests).toEqual([]);
    expect(restoredRequests).toEqual([]);
});

test('rejects invalid Editor SVG imports without changing the stack or undo history', async ({ context, page, baseURL }) => {
    const requests = await blockExternalRequests(context, baseURL);
    await seedArtwork(page);
    await editorButton(page, 'Add text layer').click();
    await selectLayer(page, 'Text');
    await editField(page, 'Text content', 'Recover this edit');
    await editorButton(page, 'Undo').click();
    await expect(field(page, 'Text content')).toHaveValue('Text');
    await expect(editorButton(page, 'Redo')).toBeEnabled();

    const before = await readLayers(page);
    const raster = await readFile(new URL('./fixtures/four-colors.png', import.meta.url));
    for (const { name, source, error } of invalidSvg) {
        await field(page, 'Add image layers').setInputFiles([
            { name: 'valid-overlay.png', mimeType: 'image/png', buffer: raster },
            { name, mimeType: 'image/svg+xml', buffer: Buffer.from(source, 'utf8') },
        ]);
        await expect(page.getByRole('alert')).toContainText(name);
        await expect(page.getByRole('alert')).toHaveText(error);
        await expect(layerNames(page)).toHaveText(['Text', 'Base']);
        await expect(editorButton(page, 'Redo')).toBeEnabled();
        expect(await readLayers(page)).toEqual(before);
    }
    await editorButton(page, 'Redo').click();
    await expect(field(page, 'Text content')).toHaveValue('Recover this edit');
    await editorButton(page, 'Undo').click();
    await expect(field(page, 'Text content')).toHaveValue('Text');
    await editorButton(page, 'Undo').click();
    await expect(layerNames(page)).toHaveText(['Base']);
    expect(requests).toEqual([]);
});

test('restores a pre-change raster ZIP and exports its edited stack as v1', async ({ context, page, baseURL }, testInfo) => {
    await blockExternalRequests(context, baseURL);
    await page.goto('/');
    await expect(importArchive(page, await readFile(legacyFixture))).resolves.toMatchObject({
        importedImageIds: [legacyId], missingAssetFiles: [],
    });
    await page.reload();
    await openArtwork(page, legacyArtwork);
    await expect(layerNames(page)).toHaveText(['Overlay', 'Base']);
    await selectLayer(page, 'Overlay');
    await field(page, 'Overlay name').fill('Revised raster overlay');
    await expect(layerRow(page, 'Revised raster overlay')).toBeVisible();
    await saveArtwork(page);
    const exported = await downloadArchiveZip(page, testInfo.outputPath('reexported-raster-v1.zip'), legacyArtwork);
    const zip = await JSZip.loadAsync(exported);
    expect(await readManifest(zip)).toMatchObject({
        version: 1,
        images: [{ id: legacyId, layerStack: { layers: [{ kind: 'base' }, { kind: 'uploaded', name: 'Revised raster overlay' }] } }],
    });
    expect(zip.file(/\.png$/)).toHaveLength(3);
});

test('Archive refuses a missing or invalid raster layer and exports its original pixels after repair', async ({ context, page, baseURL }, testInfo) => {
    await blockExternalRequests(context, baseURL);
    await page.goto('/');
    const original = await readFile(legacyFixture);
    const file = `aura-${legacyId}-layer-overlay.png`;
    const expected = await (await JSZip.loadAsync(original)).file(file)!.async('nodebuffer');
    await importArchive(page, original);

    async function setOverlay(asset: string | null) {
        await page.evaluate(async ({ key, asset }) => {
            const path = '/src/services/StorageService.ts';
            const { storage }: typeof import('../src/services/StorageService') = await import(path);
            if (asset === null) await storage.remove(key);
            else await storage.save(key, asset);
        }, { key: `layer_${legacyId}_overlay`, asset });
        await page.reload();
        await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Archive', exact: true }).click();
    }

    const downloads: string[] = [];
    const pageFetches: string[] = [];
    page.on('download', (download) => downloads.push(download.suggestedFilename()));
    page.on('request', (request) => {
        if (request.resourceType() === 'fetch' && request.url() === page.url()) pageFetches.push(request.url());
    });
    await page.route('**/failed-layer', (route) => route.fulfill({ status: 404, contentType: 'image/png', body: expected }));
    await page.route('**/invalid-layer', (route) => route.fulfill({ contentType: 'image/png', body: '<!doctype html>' }));
    await page.route('**/truncated-layer', (route) => route.fulfill({ contentType: 'image/jpeg', body: Buffer.from([0xff, 0xd8, 0xff]) }));
    for (const asset of [null, '/failed-layer', '/invalid-layer', '/truncated-layer']) {
        await setOverlay(asset);
        await editorButton(page, `Select image: ${legacyArtwork}`).click();
        await editorButton(page, 'Download as ZIP').click();
        await expect(page.getByRole('alert')).toContainText('Overlay');
        await expect(page.getByRole('alert')).toContainText(legacyArtwork);
        expect(pageFetches).toEqual([]);
        expect(downloads).toEqual([]);
        await page.screenshot({ path: testInfo.outputPath(`${asset?.slice(1) ?? 'missing-layer'}.png`) });
    }

    await setOverlay(`data:image/png;base64,${expected.toString('base64')}`);
    const exported = await downloadArchiveZip(page, testInfo.outputPath('repaired.zip'), legacyArtwork);
    const zip = await JSZip.loadAsync(exported);
    const actual = await zip.file(file)!.async('nodebuffer');
    const { width, height, maxChannelDelta } = await inspectPixels(page, actual, { x: 0, y: 0, width: 34, height: 30 }, { comparison: expected });
    expect(maxChannelDelta).toBe(0);
    expect(downloads).toHaveLength(1);
    await writeFile(testInfo.outputPath('repaired-layer-comparison.json'), JSON.stringify({ width, height, maxChannelDelta }, null, 2));
});
