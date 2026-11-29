import { readFile, writeFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { OPENAI_IMAGE_MODEL } from '../src/utils/openaiModels';

const cases = [
    { name: 'right angle', x: 250, y: 120, rotation: 90, mask: false, whole: false },
    { name: 'oblique masked layer', x: 150.25, y: 120.75, rotation: 37, mask: true, whole: false },
    { name: 'composition edge', x: -40, y: 120, rotation: 90, mask: false, whole: false },
    { name: 'whole composition at edge', x: -40, y: 120, rotation: 90, mask: false, whole: true },
    { name: 'base and rotated selection', x: -40, y: 120, rotation: 90, mask: false, whole: false },
];

async function editorMismatchCount(page: Page, expectedUrl: string) {
    const canvas = page.locator('.editor-stage canvas').first();
    await expect(canvas).toHaveJSProperty('width', 500);
    await expect(canvas).toHaveJSProperty('height', 500);
    return canvas.evaluate(async (element, url) => {
        if (!(element instanceof HTMLCanvasElement)) throw new Error('Expected Editor canvas');
        const context = element.getContext('2d');
        if (!context) throw new Error('Canvas unavailable');
        const image = await createImageBitmap(await (await fetch(url)).blob());
        const expectedCanvas = document.createElement('canvas');
        expectedCanvas.width = element.width;
        expectedCanvas.height = element.height;
        const expectedContext = expectedCanvas.getContext('2d');
        if (!expectedContext) throw new Error('Canvas unavailable');
        expectedContext.drawImage(image, 0, 0);
        image.close();
        const actual = context.getImageData(0, 0, element.width, element.height).data;
        const expected = expectedContext.getImageData(0, 0, element.width, element.height).data;
        let mismatches = 0;
        for (let index = 0; index < actual.length; index += 1) {
            if (Math.abs(actual[index] - expected[index]) > 2) mismatches += 1;
        }
        return mismatches;
    }, expectedUrl);
}

async function openEditor(page: Page) {
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Archive', exact: true }).click();
    await page.getByRole('button', { name: 'Open image: Rotated artwork', exact: true }).click();
    await page.getByRole('dialog', { name: 'Image details' }).getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.locator('.editor-stage canvas').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save as copy', exact: true })).toBeEnabled();
}

test('PNG export matches the preview of a filtered fractional quarter-turn layer', async ({ page, context, baseURL }, testInfo) => {
    await context.route('**/*', (route) => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
    await page.goto('/');
    await page.evaluate(async (model) => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 256;
        const drawing = canvas.getContext('2d');
        if (!drawing) throw new Error('Canvas unavailable');
        drawing.fillStyle = '#2878c8';
        drawing.fillRect(0, 0, 256, 256);
        const base = canvas.toDataURL();
        canvas.width = 64;
        canvas.height = 53;
        drawing.fillStyle = '#dc6428';
        drawing.fillRect(0, 0, 64, 53);
        drawing.clearRect(0, 0, 64 / 3, 53 / 2);
        drawing.fillStyle = 'rgba(102,44,170,.65)';
        drawing.fillRect(32, 0, 32, 53);
        const modulePath = '/src/archive/ArchiveStore.ts';
        const { archiveStore }: typeof import('../src/archive/ArchiveStore') = await import(modulePath);
        const common = { blendMode: 'normal', visible: true } as const;
        await archiveStore.save({
            id: 'rotation-parity', url: base, prompt: 'Rotated artwork', timestamp: '2026-09-29',
            model, width: 256, height: 256, quality: 'medium', aspectRatio: '256x256', background: 'auto',
            layerStack: {
                canvasWidth: 256, canvasHeight: 256,
                adjustments: { brightness: 86, contrast: 122, saturation: 87, filter: 'none' },
                layers: [
                    { ...common, id: 'base', name: 'Base', kind: 'base', assetUrl: base, x: 0, y: 0, width: 256, height: 256, rotation: 0, opacity: 1, locked: true },
                    {
                        ...common, id: 'rotated', name: 'Rotated', kind: 'uploaded', assetUrl: canvas.toDataURL(),
                        x: 40.4, y: 42.25, width: 99.6, height: 80.4, rotation: 90, opacity: 0.56, locked: false,
                        adjustments: { brightness: 73, contrast: 109, saturation: 174, filter: 'grayscale(100%)' },
                    },
                ],
            },
        });
    }, OPENAI_IMAGE_MODEL);
    await page.reload();
    await openEditor(page);
    const brightness = page.getByRole('slider', { name: 'Brightness', exact: true });
    await brightness.press('ArrowRight');
    await expect(brightness).toHaveValue('87');
    const previewCanvas = page.locator('.editor-stage canvas').first();
    await expect(previewCanvas).toHaveJSProperty('width', 256);
    await expect(previewCanvas).toHaveJSProperty('height', 256);
    await expect.poll(async () => (await previewCanvas.boundingBox())?.width).toBe(256);
    await expect.poll(() => previewCanvas.evaluate((element) => {
        if (!(element instanceof HTMLCanvasElement)) throw new Error('Expected Editor canvas');
        const drawing = element.getContext('2d');
        if (!drawing) throw new Error('Canvas unavailable');
        const base = drawing.getImageData(0, 0, 1, 1).data;
        const overlay = drawing.getImageData(100, 100, 1, 1).data;
        return base[3] === 255 && overlay.some((channel, index) => channel !== base[index]);
    })).toBe(true);
    const preview = await previewCanvas.evaluate((element) => {
        if (!(element instanceof HTMLCanvasElement)) throw new Error('Expected Editor canvas');
        return element.toDataURL().split(',')[1];
    });
    await writeFile(testInfo.outputPath('preview.png'), Buffer.from(preview, 'base64'));

    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Open image: Rotated artwork', exact: true }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('dialog', { name: 'Image details' }).getByRole('button', { name: 'Download', exact: true }).click();
    const exportPath = testInfo.outputPath('export.png');
    await (await download).saveAs(exportPath);
    const exported = (await readFile(exportPath)).toString('base64');
    const maxChannelDelta = await page.evaluate(async ({ preview, exported }) => {
        const decode = async (base64: string) => {
            const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
            const canvas = document.createElement('canvas');
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            const drawing = canvas.getContext('2d');
            if (!drawing) throw new Error('Canvas unavailable');
            drawing.drawImage(bitmap, 0, 0);
            bitmap.close();
            return drawing.getImageData(0, 0, canvas.width, canvas.height);
        };
        const actual = await decode(exported);
        const expected = await decode(preview);
        if (actual.width !== expected.width || actual.height !== expected.height) {
            throw new Error('Preview and export dimensions differ');
        }
        return actual.data.reduce((max, channel, index) => Math.max(max, Math.abs(channel - expected.data[index])), 0);
    }, { preview, exported });
    expect(maxChannelDelta).toBeLessThanOrEqual(2);
});

for (const scenario of cases) {
    test(`rotated artwork survives AI and save/reopen: ${scenario.name}`, async ({ page, context, baseURL }, testInfo) => {
        const uploads: { name: string; data: Buffer }[] = [];
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await context.route('**/*', async (route) => {
            const request = route.request();
            if (request.url() === 'https://api.openai.com/v1/images/edits') {
                const form = await new Response(new Uint8Array(request.postDataBuffer() ?? []), {
                    headers: { 'content-type': request.headers()['content-type'] },
                }).formData();
                for (const name of ['image[]', 'mask']) {
                    for (const value of form.getAll(name)) {
                        if (typeof value !== 'string') uploads.push({ name, data: Buffer.from(await value.arrayBuffer()) });
                    }
                }
                const source = uploads.find((upload) => upload.name === 'image[]');
                if (!source) throw new Error('Missing selected source');
                await route.fulfill({ json: { data: [{ b64_json: source.data.toString('base64') }] } });
            } else if (new URL(request.url()).origin === baseURL) {
                await route.continue();
            } else {
                await route.abort();
            }
        });
        await page.goto('/');
        await page.evaluate(async ({ geometry, model }) => {
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 500;
            const drawing = canvas.getContext('2d');
            if (!drawing) throw new Error('Canvas unavailable');
            drawing.fillStyle = '#eeeeee';
            drawing.fillRect(0, 0, 500, 500);
            const base = canvas.toDataURL();
            canvas.width = 200;
            canvas.height = 220;
            drawing.fillStyle = '#ff0000';
            drawing.fillRect(0, 0, 200, 220);
            drawing.fillStyle = '#0000ff';
            drawing.fillRect(0, 0, 200, 10);
            drawing.fillStyle = '#00ff00';
            drawing.fillRect(0, 210, 200, 10);
            const artwork = canvas.toDataURL();
            const modulePath = '/src/archive/ArchiveStore.ts';
            const { archiveStore } = await import(modulePath);
            localStorage.setItem('aura_openapi_key', JSON.stringify('sk-e2e-never-sent'));
            const common = { opacity: 1, blendMode: 'normal', visible: true };
            await archiveStore.save({
                id: 'rotation-test', url: base, prompt: 'Rotated artwork', timestamp: '2026-09-29',
                model, width: 500, height: 500, quality: 'medium', aspectRatio: '500x500', background: 'auto',
                layerStack: { canvasWidth: 500, canvasHeight: 500, layers: [
                    { ...common, id: 'base', name: 'Base', kind: 'base', assetUrl: base, x: 0, y: 0, width: 500, height: 500, rotation: 0, locked: true },
                    { ...common, id: 'rotated', name: 'Rotated', kind: 'uploaded', assetUrl: artwork, x: geometry.x, y: geometry.y, width: 200, height: 220, rotation: geometry.rotation, locked: false },
                ] },
            });
        }, { geometry: scenario, model: OPENAI_IMAGE_MODEL });
        await page.reload();
        await openEditor(page);
        const expected = await page.evaluate(async () => {
            const storePath = '/src/archive/ArchiveStore.ts';
            const renderPath = '/src/editor/renderLayerStack.ts';
            const { archiveStore } = await import(storePath);
            const { renderLayerStackToDataUrl } = await import(renderPath);
            const image = await archiveStore.get('rotation-test');
            return renderLayerStackToDataUrl(image.layerStack, { brightness: 100, contrast: 100, saturation: 100, filter: 'none' });
        });
        const assertPlacement = async () => {
            await expect.poll(() => editorMismatchCount(page, expected), {
                message: 'Editor artwork must retain its saved composition position',
            }).toBeLessThan(1500);
        };
        await assertPlacement();
        await page.screenshot({ path: testInfo.outputPath('before.png'), fullPage: true });

        if (!scenario.whole) await page.locator('.layer-name').filter({ hasText: 'Rotated' }).click({ modifiers: scenario.name === 'base and rotated selection' ? ['Shift'] : [] });
        if (scenario.name === 'right angle') {
            const stage = await page.locator('.editor-stage').boundingBox();
            if (!stage) throw new Error('Missing Editor stage');
            const readLayer = () => page.evaluate(async () => {
                const modulePath = '/src/editor/editorDraftStorage.ts';
                const { loadEditorDraft } = await import(modulePath);
                const draft = await loadEditorDraft('rotation-test');
                return draft?.layerStack.layers.find((layer: { id: string }) => layer.id === 'rotated');
            });
            await page.mouse.move(stage.x + 350, stage.y + 230);
            await page.mouse.down();
            await page.mouse.move(stage.x + 370, stage.y + 245, { steps: 8 });
            await page.mouse.up();
            await expect.poll(readLayer).toMatchObject({ x: 270, y: 135, width: 200, height: 220, rotation: 90 });
            await page.getByRole('button', { name: 'Undo', exact: true }).click();
            await expect.poll(readLayer).toMatchObject({ x: 250, y: 120 });
            await page.mouse.move(stage.x + 240, stage.y + 330);
            await page.mouse.down();
            await page.mouse.move(stage.x + 218, stage.y + 350, { steps: 8 });
            await page.mouse.up();
            await expect.poll(async () => (await readLayer())?.width).toBeGreaterThan(210);
            const resized = await readLayer();
            expect(resized.width / resized.height).toBeCloseTo(200 / 220);
            expect(resized.x + resized.width / 2 + resized.height / 2).toBeCloseTo(460);
            expect(resized.y + resized.height / 2 - resized.width / 2).toBeCloseTo(130);
            await page.getByRole('button', { name: 'Undo', exact: true }).click();
            await expect.poll(readLayer).toMatchObject({ x: 250, y: 120, width: 200, height: 220, rotation: 90 });
        }
        await page.locator('.ai-edit-section > summary').click();
        await page.locator('.editor-container').getByLabel('Image model', { exact: true }).selectOption(OPENAI_IMAGE_MODEL);
        let maskPixels: number[] | undefined;
        if (scenario.mask) {
            await page.getByRole('button', { name: 'Mask', exact: true }).click();
            const maskCanvas = page.locator('.transform-mask-canvas');
            await expect(maskCanvas).toBeVisible();
            await maskCanvas.click({ position: { x: 24, y: 24 } });
            maskPixels = await maskCanvas.evaluate((element) => {
                if (!(element instanceof HTMLCanvasElement)) throw new Error('Expected mask canvas');
                return Array.from(element.getContext('2d')!.getImageData(0, 0, element.width, element.height).data);
            });
            await page.getByRole('button', { name: 'Apply Mask', exact: true }).click();
            await expect(page.getByRole('dialog', { name: 'Transform mask', exact: true })).toBeHidden();
        }
        await page.getByLabel('AI transformation prompt').fill('Return selected artwork unchanged');
        await page.getByRole('button', { name: 'Transform with AI', exact: true }).click();
        await expect(page.getByLabel('AI result name', { exact: true })).toBeVisible();
        expect(uploads.filter((upload) => upload.name === 'image[]')).toHaveLength(scenario.whole ? 1 : 2);
        for (const [index, upload] of uploads.entries()) await writeFile(testInfo.outputPath(`request-${index}.png`), upload.data);
        const source = uploads[0].data.toString('base64');
        const sourcePixels = await page.evaluate(async (base64) => {
            const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
            const canvas = document.createElement('canvas');
            canvas.width = image.width;
            canvas.height = image.height;
            const drawing = canvas.getContext('2d');
            if (!drawing) throw new Error('Canvas unavailable');
            drawing.drawImage(image, 0, 0);
            const pixels = drawing.getImageData(0, 0, image.width, image.height).data;
            let red = 0, blue = 0, green = 0;
            for (let i = 0; i < pixels.length; i += 4) {
                if (pixels[i] === 255 && pixels[i + 1] === 0 && pixels[i + 2] === 0) red++;
                if (pixels[i] === 0 && pixels[i + 1] === 0 && pixels[i + 2] === 255) blue++;
                if (pixels[i] === 0 && pixels[i + 1] === 255 && pixels[i + 2] === 0) green++;
            }
            return { width: image.width, height: image.height, red, blue, green };
        }, source);
        if (scenario.name === 'base and rotated selection') {
            expect(sourcePixels).toMatchObject({ width: 550, height: 500, red: 40000, blue: 2000, green: 2000 });
        } else if (scenario.rotation === 90 && !scenario.whole) {
            expect(sourcePixels).toEqual({ width: 220, height: 200, red: 40000, blue: 2000, green: 2000 });
        } else if (scenario.whole) {
            expect(sourcePixels).toMatchObject({ width: 500, height: 500 });
        } else {
            expect(sourcePixels.blue).toBeGreaterThan(1500);
            expect(sourcePixels.green).toBeGreaterThan(1500);
        }
        if (maskPixels) {
            const mask = uploads.find((upload) => upload.name === 'mask');
            expect(mask).toBeDefined();
            const decoded = await page.evaluate(async (base64) => {
                const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
                const canvas = document.createElement('canvas');
                canvas.width = image.width;
                canvas.height = image.height;
                const drawing = canvas.getContext('2d')!;
                drawing.drawImage(image, 0, 0);
                return { width: image.width, height: image.height, pixels: Array.from(drawing.getImageData(0, 0, image.width, image.height).data) };
            }, mask!.data.toString('base64'));
            expect([decoded.width, decoded.height]).toEqual([sourcePixels.width, sourcePixels.height]);
            expect(decoded.pixels.filter((_, index) => index % 4 === 3)).toEqual(maskPixels.filter((_, index) => index % 4 === 3).map((alpha) => 255 - alpha));
        }
        await page.locator('.layer-name').filter({ hasText: 'Base' }).click();
        await assertPlacement();
        await page.getByRole('button', { name: 'Save changes', exact: true }).click();
        await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Open image: Rotated artwork', exact: true })).toBeVisible();
        await page.reload();
        await openEditor(page);
        await assertPlacement();
        await page.screenshot({ path: testInfo.outputPath('reopened.png'), fullPage: true });
        await writeFile(testInfo.outputPath('pixels.json'), JSON.stringify({ scenario, sourcePixels, errors }, null, 2));
        expect(errors).toEqual([]);
    });
}
