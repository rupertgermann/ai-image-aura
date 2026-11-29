import { readFile, writeFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

const artwork = 'Layer effects color study';
const baseColor = [40, 120, 200, 255];
const overlayColor = [220, 100, 40, 255];
const dimmedOverlay = [176, 80, 32, 255];
const grayscaleOverlay = [97, 97, 97, 255];
const sepiaBase = [87, 78, 61, 255];
const combinedColors = [[42, 38, 29, 255], [53, 47, 37, 255]];

function effectControls(page: Page) {
    return {
        target: page.getByRole('combobox', { name: 'Effect target', exact: true }),
        overlay: page.getByRole('button', { name: 'Overlay.png 100%', exact: true }),
        base: page.getByRole('button', { name: 'Base Base', exact: true }),
        brightness: page.getByRole('slider', { name: 'Brightness', exact: true }),
        normal: page.getByRole('button', { name: 'Normal', exact: true }),
        grayscale: page.getByRole('button', { name: 'B&W', exact: true }),
        sepia: page.getByRole('button', { name: 'Sepia', exact: true }),
    };
}

function artworkDetails(page: Page) {
    return page.getByRole('dialog', { name: 'Image details' });
}

async function editArtwork(page: Page, title = artwork) {
    await page.getByRole('button', { name: `Open image: ${title}`, exact: true }).click();
    await artworkDetails(page).getByRole('button', { name: 'Edit', exact: true }).click();
}

async function generateArtwork(page: Page, title: string, base64: string) {
    await page.route('https://api.openai.com/v1/images/generations', (route) => route.fulfill({ json: { data: [{ b64_json: base64 }] } }));
    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    await nav.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByLabel('OpenAI API Key', { exact: true }).fill('synthetic-key-never-sent');
    await page.locator('section').filter({ has: page.getByRole('heading', { name: 'OpenAI API Key', exact: true }) })
        .getByRole('button', { name: 'Save key', exact: true }).click();
    await nav.getByRole('button', { name: 'Generate', exact: true }).click();
    await page.getByLabel('Prompt', { exact: true }).fill(title);
    await page.getByRole('button', { name: 'Generate image', exact: true }).click();
    await page.getByRole('button', { name: 'Save to Archive', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Saved to Archive', exact: true })).toBeDisabled();
    await nav.getByRole('button', { name: 'Archive', exact: true }).click();
    await editArtwork(page, title);
}

async function saveArtwork(page: Page) {
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
    await page.reload();
}

async function downloadArtwork(page: Page, title: string, path: string) {
    await page.getByRole('button', { name: `Open image: ${title}`, exact: true }).click();
    const download = page.waitForEvent('download');
    await artworkDetails(page).getByRole('button', { name: 'Download', exact: true }).click();
    await (await download).saveAs(path);
    return readFile(path);
}

async function previewPng(page: Page) {
    const canvas = page.locator('.editor-stage canvas').first();
    await canvas.scrollIntoViewIfNeeded();
    const bounds = await canvas.boundingBox();
    if (!bounds) throw new Error('Editor canvas is unavailable');
    // The centered canvas can start at a fractional pixel, so skip the surrounding frame.
    return page.screenshot({
        scale: 'css',
        clip: { x: Math.ceil(bounds.x), y: Math.ceil(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height) },
    });
}

async function inspectPng(page: Page, png: Buffer, comparison?: Buffer, scaledRow?: 'edge' | 'stripes') {
    return page.evaluate(async ({ png, comparison, scaledRow }) => {
        const decode = async (base64: string, size?: ImageData) => {
            const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
            const canvas = document.createElement('canvas');
            canvas.width = size?.width ?? image.width;
            canvas.height = size?.height ?? image.height;
            const drawing = canvas.getContext('2d');
            if (!drawing) throw new Error('Canvas unavailable');
            drawing.drawImage(image, 0, 0, canvas.width, canvas.height);
            image.close();
            return drawing.getImageData(0, 0, canvas.width, canvas.height);
        };
        const image = await decode(png);
        const sampleRow = Math.floor(image.height * (scaledRow === 'stripes' ? 0.75 : 0.25)) * image.width;
        const colors = [0.1, 0.65].map((fraction) => {
            const offset = (sampleRow + Math.floor(image.width * fraction)) * 4;
            return Array.from(image.data.subarray(offset, offset + 4));
        });
        if (!comparison) return { colors };
        const other = await decode(comparison, scaledRow ? image : undefined);
        if (image.width !== other.width || image.height !== other.height) throw new Error('Preview and export dimensions differ');
        const start = scaledRow ? (sampleRow + Math.floor(image.width / 2) - 8) * 4 : 0;
        const end = scaledRow ? start + 16 * 4 : image.data.length;
        let maxChannelDelta = 0;
        for (let index = start; index < end; index++) {
            maxChannelDelta = Math.max(maxChannelDelta, Math.abs(image.data[index] - other.data[index]));
        }
        const centerRed = scaledRow ? [...image.data.subarray(start, end)].filter((_, index) => index % 4 === 0) : undefined;
        return { colors, maxChannelDelta, centerRed, width: image.width, height: image.height };
    }, { png: png.toString('base64'), comparison: comparison?.toString('base64'), scaledRow });
}

async function expectPreview(page: Page, expected: number[][]) {
    await expect.poll(async () => {
        const { colors } = await inspectPng(page, await previewPng(page));
        return Math.max(...colors.flatMap((pixel, point) => pixel.map((channel, index) => Math.abs(channel - expected[point][index]))));
    }).toBeLessThanOrEqual(2);
}

async function expectSavedControls(page: Page) {
    const { target, overlay, base, brightness, grayscale, sepia } = effectControls(page);
    await expect(overlay).toBeVisible();
    await target.selectOption({ label: 'Composition' });
    await expect(brightness).toHaveValue('40');
    await expect(sepia).toHaveAttribute('aria-pressed', 'true');
    await overlay.click();
    await target.selectOption({ label: 'Selected layer' });
    await expect(brightness).toHaveValue('80');
    await expect(grayscale).toHaveAttribute('aria-pressed', 'true');
    await base.click();
    await expect(brightness).toHaveValue('60');
    await expect(sepia).toHaveAttribute('aria-pressed', 'true');
    await expectPreview(page, combinedColors);
}

test.beforeEach(async ({ context, baseURL }) => {
    await context.route('**/*', (route) => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
});

test('targets independent layer effects and preserves them in the preview, PNG, and archive ZIP', async ({ page, browser, baseURL }, testInfo) => {
    const viewport = { width: 1800, height: 1450 };
    await page.setViewportSize(viewport);
    await page.goto('/');
    const { base, overlay } = await page.evaluate(({ baseColor, overlayColor }) => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1024;
        const drawing = canvas.getContext('2d');
        if (!drawing) throw new Error('Canvas unavailable');
        const paint = (color: number[]) => {
            drawing.fillStyle = `rgb(${color.slice(0, 3).join(' ')})`;
            drawing.fillRect(0, 0, canvas.width, canvas.height);
            return canvas.toDataURL().split(',')[1];
        };
        return { base: paint(baseColor), overlay: paint(overlayColor) };
    }, { baseColor, overlayColor });
    await generateArtwork(page, artwork, base);
    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    await page.getByLabel('Add image layers', { exact: true }).setInputFiles({
        name: 'Overlay.png', mimeType: 'image/png', buffer: Buffer.from(overlay, 'base64'),
    });

    const controls = effectControls(page);
    await expect(controls.overlay).toBeVisible();
    await expectPreview(page, [baseColor, overlayColor]);
    await expect(controls.target.locator('option:checked')).toHaveText('Composition');
    await controls.overlay.click();
    await controls.target.selectOption({ label: 'Selected layer' });
    await controls.brightness.press('PageDown');
    await expect(controls.brightness).toHaveValue('80');
    await expectPreview(page, [baseColor, dimmedOverlay]);

    const undo = page.getByRole('button', { name: 'Undo', exact: true });
    const redo = page.getByRole('button', { name: 'Redo', exact: true });
    await undo.click();
    await expect(controls.brightness).toHaveValue('100');
    await expectPreview(page, [baseColor, overlayColor]);
    await redo.click();
    await expect(controls.brightness).toHaveValue('80');
    await expectPreview(page, [baseColor, dimmedOverlay]);

    await controls.grayscale.click();
    await expectPreview(page, [baseColor, grayscaleOverlay]);
    await undo.click();
    await expect(controls.normal).toHaveAttribute('aria-pressed', 'true');
    await expectPreview(page, [baseColor, dimmedOverlay]);
    await redo.click();
    await expect(controls.grayscale).toHaveAttribute('aria-pressed', 'true');
    await expectPreview(page, [baseColor, grayscaleOverlay]);

    await controls.base.click();
    await expect(controls.brightness).toHaveValue('100');
    await expect(controls.normal).toHaveAttribute('aria-pressed', 'true');
    await controls.brightness.press('PageDown');
    await controls.brightness.press('PageDown');
    await expect(controls.brightness).toHaveValue('60');
    await controls.sepia.click();
    await expectPreview(page, [sepiaBase, grayscaleOverlay]);
    await controls.overlay.click();
    await expect(controls.brightness).toHaveValue('80');
    await expect(controls.grayscale).toHaveAttribute('aria-pressed', 'true');

    await controls.target.selectOption({ label: 'Composition' });
    await expect(controls.brightness).toHaveValue('100');
    await expect(controls.normal).toHaveAttribute('aria-pressed', 'true');
    await controls.brightness.press('PageDown');
    await controls.brightness.press('PageDown');
    await controls.brightness.press('PageDown');
    await expect(controls.brightness).toHaveValue('40');
    await expectPreview(page, [[35, 31, 24, 255], [39, 39, 39, 255]]);
    await controls.sepia.click();
    await page.keyboard.press('Escape');
    await expect(controls.overlay).toHaveAttribute('aria-pressed', 'false');
    await expectPreview(page, combinedColors);
    const preview = await previewPng(page);
    await writeFile(testInfo.outputPath('editor-preview.png'), preview);
    await page.screenshot({ path: testInfo.outputPath('editor-controls.png'), fullPage: true });

    await saveArtwork(page);
    const png = await downloadArtwork(page, artwork, testInfo.outputPath('flattened-export.png'));
    const exported = await inspectPng(page, png, preview);
    await writeFile(testInfo.outputPath('export-pixel-comparison.json'), JSON.stringify(exported, null, 2));
    expect(exported.maxChannelDelta).toBeLessThanOrEqual(2);

    await artworkDetails(page).getByRole('button', { name: 'Edit', exact: true }).click();
    await expectSavedControls(page);
    await nav.getByRole('button', { name: 'Archive', exact: true }).click();
    await page.getByRole('button', { name: `Select image: ${artwork}`, exact: true }).click();
    const zipPath = testInfo.outputPath('archive-layer-effects.zip');
    const downloadZip = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download as ZIP', exact: true }).click();
    await (await downloadZip).saveAs(zipPath);

    const restoredContext = await browser.newContext({ baseURL, viewport, serviceWorkers: 'block' });
    await restoredContext.route('**/*', (route) => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
    try {
        const restored = await restoredContext.newPage();
        await restored.goto('/');
        const summary = await restored.evaluate(async (bytes) => {
            const transferPath = '/src/archive/ArchiveTransfer.ts';
            const archivePath = '/src/archive/ArchiveStore.ts';
            const lineagePath = '/src/lineage/LineageStore.ts';
            const { importArchiveZip }: typeof import('../src/archive/ArchiveTransfer') = await import(transferPath);
            const { archiveStore }: typeof import('../src/archive/ArchiveStore') = await import(archivePath);
            const { lineageStore }: typeof import('../src/lineage/LineageStore') = await import(lineagePath);
            return importArchiveZip(new Uint8Array(bytes), { archiveStore, lineageStore });
        }, Array.from(await readFile(zipPath)));
        expect(summary.importedImageIds).toHaveLength(1);
        expect(summary.missingAssetFiles).toEqual([]);
        await restored.reload();
        await restored.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Archive', exact: true }).click();
        await editArtwork(restored);
        await expectSavedControls(restored);
        await restored.screenshot({ path: testInfo.outputPath('restored-editor.png'), fullPage: true });
    } finally {
        await restoredContext.close();
    }
});

test('keeps base-only effects editable and matches the downscaled export', async ({ page }, testInfo) => {
    const title = 'Base-only blur study';
    await page.setViewportSize({ width: 1440, height: 699 });
    await page.goto('/');
    const source = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1024;
        const drawing = canvas.getContext('2d');
        if (!drawing) throw new Error('Canvas unavailable');
        drawing.fillRect(0, 0, canvas.width, canvas.height);
        drawing.fillStyle = 'white';
        drawing.fillRect(canvas.width / 2, 0, canvas.width / 2, canvas.height / 2);
        drawing.fillStyle = '#c8c8c8';
        for (let x = 1; x < canvas.width; x += 2) {
            drawing.fillRect(x, canvas.height / 2, 1, canvas.height / 2);
        }
        return canvas.toDataURL().split(',')[1];
    });
    await generateArtwork(page, title, source);
    const { target, base, brightness, normal } = effectControls(page);
    await base.click();
    await target.selectOption({ label: 'Selected layer' });
    await brightness.press('PageDown');
    await expect(brightness).toHaveValue('80');
    await saveArtwork(page);
    await editArtwork(page, title);
    await base.click();
    await target.selectOption({ label: 'Selected layer' });
    await expect(brightness).toHaveValue('80');
    await expectPreview(page, [[0, 0, 0, 255], [204, 204, 204, 255]]);
    await brightness.press('PageUp');
    await expectPreview(page, [[0, 0, 0, 255], [255, 255, 255, 255]]);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await target.selectOption({ label: 'Composition' });
    const soft = page.getByRole('button', { name: 'Soft', exact: true });
    await soft.click();
    await expect(soft).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    await expect(base).toHaveAttribute('aria-pressed', 'false');
    const preview = await previewPng(page);
    await writeFile(testInfo.outputPath('scaled-soft-preview.png'), preview);
    await saveArtwork(page);
    const png = await downloadArtwork(page, title, testInfo.outputPath('soft-export.png'));
    const comparison = await inspectPng(page, preview, png, 'edge');
    await writeFile(testInfo.outputPath('soft-edge-profile.json'), JSON.stringify(comparison, null, 2));
    expect(comparison.width).toBeLessThan(1024);
    expect(comparison.centerRed?.some((channel) => channel > 25 && channel < 179)).toBe(true);
    expect(comparison.maxChannelDelta).toBeLessThanOrEqual(16);

    await artworkDetails(page).getByRole('button', { name: 'Edit', exact: true }).click();
    await target.selectOption({ label: 'Composition' });
    await normal.click();
    await brightness.press('End');
    await expect(brightness).toHaveValue('200');
    await normal.focus();
    await page.keyboard.press('Escape');
    const brightPreview = await previewPng(page);
    await writeFile(testInfo.outputPath('scaled-brightness-preview.png'), brightPreview);
    await saveArtwork(page);
    const brightPng = await downloadArtwork(page, title, testInfo.outputPath('brightness-export.png'));
    const brightnessComparison = await inspectPng(page, brightPreview, brightPng, 'stripes');
    await writeFile(testInfo.outputPath('brightness-stripes-profile.json'), JSON.stringify(brightnessComparison, null, 2));
    expect(brightnessComparison.maxChannelDelta).toBeLessThanOrEqual(16);
});

test('preserves effects and transparency without Canvas filters', async ({ page, context }, testInfo) => {
    await context.addInitScript(() => Reflect.deleteProperty(CanvasRenderingContext2D.prototype, 'filter'));
    await page.goto('/');
    const source = await page.evaluate(() => {
        if ('filter' in CanvasRenderingContext2D.prototype) throw new Error('Native Canvas filters are still enabled');
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1024;
        const drawing = canvas.getContext('2d');
        if (!drawing) throw new Error('Canvas unavailable');
        drawing.fillStyle = 'rgba(160, 80, 40, 0.5)';
        drawing.fillRect(0, 0, 512, 1024);
        return canvas.toDataURL().split(',')[1];
    });
    const title = 'Transparent effects study';
    await generateArtwork(page, title, source);
    const canvas = page.locator('.editor-stage canvas').first();
    const canvasPng = async () => Buffer.from(await canvas.evaluate((element) => {
        if (!(element instanceof HTMLCanvasElement)) throw new Error('Editor canvas is unavailable');
        return element.toDataURL().split(',')[1];
    }), 'base64');
    const { target, base, overlay, sepia } = effectControls(page);
    const contrast = page.getByRole('slider', { name: 'Contrast', exact: true });
    const saturation = page.getByRole('slider', { name: 'Saturation', exact: true });
    const soft = page.getByRole('button', { name: 'Soft', exact: true });
    await base.click();
    await target.selectOption({ label: 'Selected layer' });
    await contrast.press('End');
    await saturation.press('Home');
    await target.selectOption({ label: 'Composition' });
    await sepia.click();

    const expected = [[86, 77, 60, 128], [0, 0, 0, 0]];
    const expectColors = () => expect.poll(async () => {
        const { colors } = await inspectPng(page, await canvasPng());
        return Math.max(...colors.flatMap((pixel, point) => pixel.map((channel, index) => Math.abs(channel - expected[point][index]))));
    }).toBeLessThanOrEqual(3);
    await expectColors();
    await saveArtwork(page);
    await editArtwork(page, title);
    await target.selectOption({ label: 'Composition' });
    await expect(sepia).toHaveAttribute('aria-pressed', 'true');
    await expectColors();
    await base.click();
    await target.selectOption({ label: 'Selected layer' });
    await expect(contrast).toHaveValue('200');
    await expect(saturation).toHaveValue('0');
    await soft.click();

    const edgePixel = () => canvas.evaluate((element) => {
        if (!(element instanceof HTMLCanvasElement)) throw new Error('Editor canvas is unavailable');
        const drawing = element.getContext('2d');
        if (!drawing) throw new Error('Canvas unavailable');
        return Array.from(drawing.getImageData(512, 256, 1, 1).data);
    });
    await expect.poll(async () => {
        const [red, green, blue, alpha] = await edgePixel();
        return Math.max(Math.abs(red - 86), Math.abs(green - 77), Math.abs(blue - 60), Math.abs(alpha - 59));
    }).toBeLessThanOrEqual(6);

    await page.getByLabel('Add image layers', { exact: true }).setInputFiles({
        name: 'Overlay.png', mimeType: 'image/png', buffer: Buffer.from(source, 'base64'),
    });
    await expect(overlay).toBeVisible();
    await target.selectOption({ label: 'Composition' });
    await soft.click();
    const stage = await canvas.boundingBox();
    if (!stage) throw new Error('Editor canvas is unavailable');
    await page.mouse.move(stage.x + 0.4 * stage.width, stage.y + 0.5 * stage.height);
    await page.mouse.down();
    try {
        await page.mouse.move(stage.x + 0.65 * stage.width, stage.y + 0.5 * stage.height, { steps: 8 });
        await expect(canvas).toHaveCSS('filter', /blur\(5px\)/);
    } finally {
        await page.mouse.up();
    }
    await expect(canvas).toHaveCSS('filter', 'none');
    await expect.poll(async () => (await inspectPng(page, await canvasPng())).colors[1][3]).toBeGreaterThan(100);

    const preview = await canvasPng();
    await writeFile(testInfo.outputPath('fallback-preview.png'), preview);
    await saveArtwork(page);
    const png = await downloadArtwork(page, title, testInfo.outputPath('fallback-export.png'));
    const comparison = await inspectPng(page, png, preview);
    await writeFile(testInfo.outputPath('fallback-pixel-comparison.json'), JSON.stringify(comparison, null, 2));
    expect(comparison.maxChannelDelta).toBeLessThanOrEqual(2);
});
