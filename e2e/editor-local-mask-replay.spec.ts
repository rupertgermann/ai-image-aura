import { readFile, writeFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { expect, test, type Page, type Route } from '@playwright/test';
import { QWEN_IMAGE_2_1_IMAGE_MODEL } from '../src/utils/openaiModels';

// Repaint at the same canvas coordinates in both profiles, after the dialog is stationary.
test.use({ reducedMotion: 'reduce' });

async function restoreZip(page: Page, bytes: Buffer) {
    return page.evaluate(async (data) => {
        const archivePath = '/src/archive/ArchiveStore.ts';
        const transferPath = '/src/archive/ArchiveTransfer.ts';
        const lineagePath = '/src/lineage/LineageStore.ts';
        const { archiveStore }: typeof import('../src/archive/ArchiveStore') = await import(archivePath);
        const { importArchiveZip }: typeof import('../src/archive/ArchiveTransfer') = await import(transferPath);
        const { lineageStore }: typeof import('../src/lineage/LineageStore') = await import(lineagePath);
        return importArchiveZip(new Uint8Array(data), { archiveStore, lineageStore });
    }, Array.from(bytes));
}

test('a saved Local mask replays on its offset selected layer', async ({ page, context, browser, baseURL }, testInfo) => {
    test.setTimeout(90_000);
    const localOrigin = 'http://127.0.0.1:6123';
    const model = QWEN_IMAGE_2_1_IMAGE_MODEL;
    const geometry = { x: 75, y: 113, width: 128, height: 96, side: 256 };
    const imageName = 'Offset layer mask fixture';
    const prompt = 'Paint the selected region blue';
    const masks: Buffer[] = [];
    let editRequests = 0;
    let checkpointName = 'flux-2-klein-4b-Q8_0.gguf';
    const localOnly = (route: Route) => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort();
    await context.route('**/*', localOnly);
    await page.goto('/');
    const fixture = await page.evaluate(async ({ geometry, imageName, model, localOrigin }) => {
        const { x, y, width, height, side } = geometry;
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Canvas unavailable');
        const paint = (width: number, height: number, color: string) => {
            canvas.width = width;
            canvas.height = height;
            context.fillStyle = color;
            context.fillRect(0, 0, width, height);
            return canvas.toDataURL();
        };
        const base = paint(side, side, '#00800080');
        const decal = paint(width, height, '#e01020');
        const result = paint(width, height, '#2060ff');
        const replayResult = paint(width, height, '#ffd020');
        paint(side, side, '#00800080');
        context.fillStyle = '#e01020';
        context.fillRect(x, y, width, height);
        const source = canvas.toDataURL();
        const archivePath = '/src/archive/ArchiveStore.ts';
        const { archiveStore } = await import(archivePath);
        localStorage.setItem('aura_local_server_url', JSON.stringify(localOrigin));
        const common = { opacity: 1, blendMode: 'normal', visible: true, rotation: 0 };
        await archiveStore.save({ id: 'offset-layer-fixture', url: source, prompt: imageName, model, timestamp: '2026-01-01T00:00:00Z',
            width: side, height: side, quality: '768', aspectRatio: '1:1', background: 'auto',
            layerStack: { canvasWidth: side, canvasHeight: side, layers: [
                { ...common, id: 'base', name: 'Base', kind: 'base', assetUrl: base, x: 0, y: 0, width: side, height: side, locked: true },
                { ...common, id: 'decal', name: 'Decal', kind: 'uploaded', assetUrl: decal, x, y, width, height, locked: false },
            ] },
        });
        return { source, result, replayResult };
    }, { geometry, imageName, model, localOrigin });
    const mockProvider = async (route: Route) => {
        const request = route.request();
        const { pathname } = new URL(request.url());
        const headers = { 'access-control-allow-origin': baseURL ?? '' };
        if (pathname === '/sdcpp/v1/capabilities') {
            return route.fulfill({ headers, json: { model: { name: checkpointName }, features: { init_image: true, mask_image: true } } });
        }
        if (pathname !== '/v1/images/edits') return route.abort();
        editRequests++;
        const form = await new Response(new Uint8Array(request.postDataBuffer() ?? []), {
            headers: { 'content-type': request.headers()['content-type'] },
        }).formData();
        const mask = form.get('mask');
        expect(form.get('prompt')).toBe(`${prompt} <sd_cpp_extra_args>{"sample_params":{"sample_steps":7}}</sd_cpp_extra_args>`);
        expect(form.get('size')).toBe(`${geometry.width}x${geometry.height}`);
        if (!(mask instanceof File)) throw new Error('Local edit was missing its mask');
        masks.push(Buffer.from(await mask.arrayBuffer()));
        const result = masks.length === 1 ? fixture.result : fixture.replayResult;
        return route.fulfill({ headers, json: { data: [{ b64_json: result.split(',')[1] }] } });
    };
    await context.route(`${localOrigin}/**`, mockProvider);

    await page.reload();
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Archive', exact: true }).click();
    const archiveCards = page.getByRole('button', { name: `Open image: ${imageName}`, exact: true });
    const details = page.getByRole('dialog', { name: 'Image details' });
    const saveCopyAndReload = async (page: Page, expectedImageCount: number) => {
        const archiveCards = page.getByRole('button', { name: `Open image: ${imageName}`, exact: true });
        await expect(page.getByLabel('AI result name')).toBeVisible();
        await page.getByRole('button', { name: 'Save as copy', exact: true }).click();
        await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
        await page.reload();
        await expect(archiveCards).toHaveCount(expectedImageCount);
        await archiveCards.first().click();
        const saved = await page.getByRole('dialog', { name: 'Image details' }).locator('img.modal-image').getAttribute('src');
        if (!saved) throw new Error('Saved Archive image is missing');
        return saved;
    };
    await archiveCards.first().click();
    await details.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('button', { name: 'Decal 100%', exact: true }).click();
    await page.locator('.ai-edit-section > summary').click();
    await page.getByLabel('AI transformation prompt').fill(prompt);
    await page.getByRole('spinbutton', { name: 'Steps', exact: true }).fill('7');
    await page.getByRole('button', { name: 'Mask', exact: true }).click();
    const canvas = page.getByRole('dialog', { name: 'Transform mask' }).locator('canvas');
    await expect(canvas).toHaveJSProperty('width', geometry.width);
    await expect(canvas).toHaveJSProperty('height', geometry.height);
    await canvas.click();
    const maskUrl = await canvas.evaluate((element) => {
        if (!(element instanceof HTMLCanvasElement)) throw new Error('Expected transform mask canvas');
        return element.toDataURL();
    });
    await page.getByRole('button', { name: 'Apply Mask', exact: true }).click();
    const transform = page.getByRole('button', { name: 'Transform with AI', exact: true });
    await transform.click();
    await expect(page.getByRole('alert').filter({ hasText: /reports FLUX\.2 klein 4B.*Qwen Image 2\.1 is selected/ })).toBeVisible();
    expect(editRequests).toBe(0);
    checkpointName = 'qwen_image_2.1_turbo_Q8_0.gguf';
    await transform.click();
    const saved = await saveCopyAndReload(page, 2);
    const compareMaskedPixels = (before: string, after: string) => page.evaluate(async ({ before, after, maskUrl, geometry }) => {
        const decode = async (url: string) => {
            const bitmap = await createImageBitmap(await (await fetch(url)).blob());
            const canvas = document.createElement('canvas');
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            const context = canvas.getContext('2d');
            if (!context) throw new Error('Canvas unavailable');
            context.drawImage(bitmap, 0, 0);
            bitmap.close();
            return context.getImageData(0, 0, canvas.width, canvas.height).data;
        };
        const [source, result, mask] = await Promise.all([before, after, maskUrl].map(decode));
        const { x, y, width, height, side } = geometry;
        let changedPainted = 0;
        let changedUnpainted = 0;
        for (let row = 0; row < side; row++) {
            for (let col = 0; col < side; col++) {
                const index = 4 * (row * side + col);
                if ([0, 1, 2, 3].every((channel) => source[index + channel] === result[index + channel])) continue;
                const inLayer = row >= y && row < y + height && col >= x && col < x + width;
                if (inLayer && mask[4 * ((row - y) * width + col - x) + 3] > 0) changedPainted++;
                else changedUnpainted++;
            }
        }
        return { changedPainted, changedUnpainted };
    }, { before, after, maskUrl, geometry });
    const counts = await compareMaskedPixels(fixture.source, saved);
    await writeFile(testInfo.outputPath('selected-layer-mask-pixels.json'), JSON.stringify(counts, null, 2));
    expect(counts.changedUnpainted).toBe(0);
    expect(counts.changedPainted).toBeGreaterThan(0);

    await details.getByRole('button', { name: 'Close image details' }).click();
    await page.getByRole('button', { name: `Select image: ${imageName}`, exact: true }).first().click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download as ZIP' }).click();
    const complete = await readFile(await (await download).path());
    await writeFile(testInfo.outputPath('painted-edit.zip'), complete);
    const zip = await JSZip.loadAsync(complete);
    const [maskFile] = zip.file(/-transform-mask\.png$/);
    expect(await maskFile.async('base64')).toEqual(maskUrl.split(',')[1]);
    zip.remove(maskFile.name);
    const incomplete = await zip.generateAsync({ type: 'nodebuffer' });

    // Recover the downloaded manifests, then import the same step without its PNG.
    for (const name of ['archive-manifest.json', 'lineage-manifest.json']) {
        const body = await zip.file(name)!.async('text');
        await page.route('/' + name, (route) => route.fulfill({ contentType: 'application/json', body }));
    }
    await page.goto('/?archiveManifest=/archive-manifest.json&lineageManifest=/lineage-manifest.json');
    await page.waitForURL(/\/$/);
    const summary = await restoreZip(page, incomplete);
    expect(summary.missingAssetFiles).toEqual([maskFile.name]);
    await page.reload();
    await archiveCards.first().click();
    await details.getByRole('button', { name: 'Load in Editor', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Edit Mask', exact: true })).toBeVisible();
    await expect(page.getByLabel('AI transformation prompt')).toHaveValue(prompt);
    await expect(page.getByRole('spinbutton', { name: 'Steps', exact: true })).toHaveValue('7');
    await page.getByRole('button', { name: 'Edit Mask', exact: true }).click();
    await expect(canvas).toHaveJSProperty('width', geometry.width);
    await expect(canvas).toHaveJSProperty('height', geometry.height);
    await page.getByRole('button', { name: 'Close mask editor', exact: true }).click();
    await transform.click();
    await expect.poll(() => masks.length).toBe(2);
    expect(masks[1].equals(masks[0])).toBe(true);
    const replayed = await saveCopyAndReload(page, 3);
    await writeFile(testInfo.outputPath('outgoing-mask.png'), masks[1]);
    await writeFile(testInfo.outputPath('before.png'), Buffer.from(saved.split(',')[1], 'base64'));
    await writeFile(testInfo.outputPath('after.png'), Buffer.from(replayed.split(',')[1], 'base64'));
    const replayedCounts = await compareMaskedPixels(saved, replayed);
    await writeFile(testInfo.outputPath('replayed-selected-layer-mask-pixels.json'), JSON.stringify(replayedCounts, null, 2));
    expect(replayedCounts.changedUnpainted).toBe(0);
    expect(replayedCounts.changedPainted).toBeGreaterThan(0);

    await details.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('button', { name: 'Hide Decal', exact: true }).click();
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
    await page.reload();
    await expect(archiveCards).toHaveCount(3);
    await archiveCards.first().click();
    await details.getByRole('button', { name: 'Load in Editor', exact: true }).last().click();
    await expect(page.getByRole('status').filter({ hasText: 'The saved mask target is unavailable.' })).toBeVisible();
    await expect(transform).toBeDisabled();
    expect(editRequests).toBe(2);
    await page.getByRole('button', { name: 'Continue without mask', exact: true }).click();
    await expect(transform).toBeEnabled();
    expect(editRequests).toBe(2);

    for (const [label, bytes] of [['missing', incomplete], ['complete', complete]] as const) {
        await test.step(`Replay the ${label} mask ZIP in an empty archive`, async () => {
            const restored = await browser.newPage({ baseURL, serviceWorkers: 'block' });
            try {
                await restored.route('**/*', localOnly);
                await restored.route(`${localOrigin}/**`, mockProvider);
                await restored.goto('/');
                await restored.evaluate((url) => localStorage.setItem('aura_local_server_url', JSON.stringify(url)), localOrigin);
                const result = await restoreZip(restored, bytes);
                expect(result.missingAssetFiles).toEqual(label === 'missing' ? [maskFile.name] : []);
                await restored.reload();
                const button = (name: string) => restored.getByRole('button', { name, exact: true });
                await restored.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Archive' }).click();
                await button(`Open image: ${imageName}`).click();
                await button('Load in Editor').click();
                await expect(restored.getByLabel('AI transformation prompt')).toHaveValue(prompt);
                if (label === 'missing') {
                    await expect(button('Transform with AI')).toBeDisabled();
                    await restored.locator('.ai-edit-section').scrollIntoViewIfNeeded();
                    await expect(restored.getByRole('status').filter({ hasText: 'The saved mask is missing' })).toBeInViewport();
                    await restored.screenshot({ path: testInfo.outputPath('zip-missing-mask.png'), animations: 'disabled' });
                    await button('Mask').click();
                    const paint = restored.getByRole('dialog', { name: 'Transform mask' }).locator('canvas');
                    await expect(paint).toHaveJSProperty('width', geometry.width);
                    await expect(paint).toHaveJSProperty('height', geometry.height);
                    await paint.click();
                    await button('Apply Mask').click();
                    expect(editRequests).toBe(2);
                }
                await expect(button('Edit Mask')).toBeVisible();
                await button('Transform with AI').click();
                const after = await saveCopyAndReload(restored, 2);
                expect(masks.at(-1)).toEqual(masks[0]);
                const counts = await compareMaskedPixels(saved, after);
                await writeFile(testInfo.outputPath(`${label}-zip-pixels.json`), JSON.stringify(counts, null, 2));
                expect(counts.changedUnpainted).toBe(0);
                expect(counts.changedPainted).toBeGreaterThan(0);
            } finally {
                await restored.close();
            }
        });
    }
});
