import { readFile, writeFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { expect, test, type Page } from '@playwright/test';
import { blockExternalRequests } from './fixtures/isolatedRoutes';
import type { ArchiveManifest, LineageManifest } from '../src/archive/ArchiveManifest';
import { OPENAI_IMAGE_MODEL } from '../src/utils/openaiModels';

const prompt = 'Portable layered artwork';
const sourceId = 'zip-source';
const fixture = await readFile(new URL('./fixtures/four-colors.png', import.meta.url));

async function importArchive(restored: Page, zipBytes: Uint8Array, mode: 'fresh' | 'reimport' = 'fresh') {
    return restored.evaluate(async ({ bytes, mode }) => {
        const transferPath = '/src/archive/ArchiveTransfer.ts';
        const archivePath = '/src/archive/ArchiveStore.ts';
        const lineagePath = '/src/lineage/LineageStore.ts';
        const { importArchiveZip }: typeof import('../src/archive/ArchiveTransfer') = await import(transferPath);
        const { archiveStore }: typeof import('../src/archive/ArchiveStore') = await import(archivePath);
        const { lineageStore }: typeof import('../src/lineage/LineageStore') = await import(lineagePath);
        if (mode === 'fresh' && (await archiveStore.list()).length) throw new Error('Restore must start with an empty archive');
        return importArchiveZip(new Uint8Array(bytes), { archiveStore, lineageStore });
    }, { bytes: Array.from(zipBytes), mode });
}

test('Archive downloads only the selection and restores an editable copy with its assets and lineage', async ({ page, context, browser, baseURL }, testInfo) => {
    await blockExternalRequests(context, baseURL);
    await page.goto('/');
    await page.evaluate(async ({ prompt, sourceId, base64, model }) => {
        const archivePath = '/src/archive/ArchiveStore.ts';
        const lineagePath = '/src/lineage/LineageStore.ts';
        const { archiveStore } = await import(archivePath);
        const { lineageStore } = await import(lineagePath);
        await archiveStore.save({
            id: sourceId, prompt, model, url: `data:image/png;base64,${base64}`,
            timestamp: '2026-01-01T00:00:00.000Z', quality: 'high', aspectRatio: '128x128', background: 'auto',
            width: 128, height: 128, favorite: true, references: [`data:image/png;base64,${base64}`],
            actualParameters: { revisedPrompt: 'Four vivid colored squares', size: '128x128', quality: 'high', elapsedMs: 1200 },
            costLedger: { version: 1, currency: 'USD', items: [{
                id: 'fixture-cost', kind: 'image-generation', operation: 'image-generation', provider: 'openai', model,
                label: 'Image generation', status: 'calculated', currency: 'USD', amountUsd: 0.04,
            }] },
        });
        await lineageStore.save({
            id: 'zip-source-generation', archiveImageId: sourceId, parentStepId: null, stepType: 'generation',
            timestamp: '2026-01-01T00:00:00.000Z', metadata: { prompt, model },
        });
    }, { prompt, sourceId, base64: fixture.toString('base64'), model: OPENAI_IMAGE_MODEL });
    await page.reload();
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Archive', exact: true }).click();
    await page.getByRole('button', { name: `Open image: ${prompt}`, exact: true }).click();
    await page.getByRole('dialog', { name: 'Image details' }).getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByLabel('Add image layers', { exact: true }).setInputFiles({ name: 'Overlay.png', mimeType: 'image/png', buffer: fixture });
    await expect(page.locator('.layer-name')).toHaveCount(2);
    const brightness = page.getByRole('slider', { name: 'Brightness', exact: true });
    await brightness.press('Home');
    for (let n = 0; n < 50; n += 1) await brightness.press('ArrowRight');
    await expect(brightness).toHaveValue('50');
    await page.getByRole('button', { name: 'Save as copy', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button', { name: `Open image: ${prompt}`, exact: true })).toHaveCount(2);
    const saved = await page.evaluate(async (sourceId) => {
        const archivePath = '/src/archive/ArchiveStore.ts';
        const { archiveStore } = await import(archivePath);
        const images = await archiveStore.list();
        return { original: images.find((image: { id: string }) => image.id === sourceId), copy: images.find((image: { id: string }) => image.id !== sourceId) };
    }, sourceId);
    expect(saved.original.url).toBe(`data:image/png;base64,${fixture.toString('base64')}`);
    expect(saved.original.layerStack).toBeUndefined();
    expect(saved.copy.layerStack.layers).toHaveLength(2);
    expect(saved.copy.layerStack.adjustments.brightness).toBe(50);

    // Newest copy comes first; the source stays unselected while its lineage is included.
    await page.getByRole('button', { name: `Select image: ${prompt}`, exact: true }).first().click();
    const downloadEvent = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download as ZIP', exact: true }).click();
    const download = await downloadEvent;
    expect(download.suggestedFilename()).toMatch(/^aura-collection-\d+\.zip$/);
    const zipPath = testInfo.outputPath('downloaded-archive.zip');
    await download.saveAs(zipPath);
    const zipBytes = await readFile(zipPath);
    const zip = await JSZip.loadAsync(zipBytes);
    const manifest: ArchiveManifest = JSON.parse(await zip.file('archive-manifest.json')!.async('text'));
    const lineage: LineageManifest = JSON.parse(await zip.file('lineage-manifest.json')!.async('text'));
    await writeFile(testInfo.outputPath('archive-manifest.json'), JSON.stringify(manifest, null, 2));
    await writeFile(testInfo.outputPath('lineage-manifest.json'), JSON.stringify(lineage, null, 2));
    expect(manifest.version).toBe(1);
    expect(manifest.images).toHaveLength(1);
    const image = manifest.images[0];
    expect(image).toMatchObject({
        id: saved.copy.id, prompt, model: OPENAI_IMAGE_MODEL, favorite: true,
        actualParameters: { revisedPrompt: 'Four vivid colored squares', size: '128x128', quality: 'high', elapsedMs: 1200 },
        costLedger: { items: [{ amountUsd: 0.04 }] },
        layerStack: { adjustments: { brightness: 50, contrast: 100, saturation: 100, filter: 'none' } },
    });
    expect(await zip.file(image.imageFileName!)!.async('nodebuffer')).toEqual(Buffer.from(saved.copy.url.split(',')[1], 'base64'));
    expect(image.references).toHaveLength(1);
    expect(image.layerStack!.layers).toHaveLength(2);
    const layerFiles = image.layerStack!.layers.map((layer) => {
        if (!('assetFileName' in layer)) throw new Error('Expected a raster layer asset in the v1 ZIP');
        return layer.assetFileName;
    });
    for (const file of [...image.references.map((reference) => reference.fileName), ...layerFiles]) {
        expect(await zip.file(file)!.async('nodebuffer')).toEqual(fixture);
    }
    expect(zip.file(`aura-${sourceId}.png`)).toBeNull();
    expect(lineage.version).toBe(1);
    expect(lineage.steps).toEqual([
        expect.objectContaining({ id: 'zip-source-generation', archiveImageId: sourceId, stepType: 'generation', parentStepId: null }),
        expect.objectContaining({ archiveImageId: saved.copy.id, stepType: 'save-as-copy', parentStepId: 'zip-source-generation' }),
    ]);
    await page.screenshot({ path: testInfo.outputPath('download-selection.png'), fullPage: true });

    const restoredContext = await browser.newContext({ baseURL, viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
    await blockExternalRequests(restoredContext, baseURL);
    try {
        const restored = await restoredContext.newPage();
        await restored.goto('/');
        const summary = await importArchive(restored, zipBytes);
        expect(summary).toEqual({
            importedImageIds: [saved.copy.id], importedStepIds: lineage.steps.map((step) => step.id),
            brokenParentReferences: [], missingAssetFiles: [],
        });
        await restored.reload();
        await restored.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Archive', exact: true }).click();
        await restored.getByRole('button', { name: `Open image: ${prompt}`, exact: true }).click();
        const details = restored.getByRole('dialog', { name: 'Image details' });
        await expect(details.locator('.modal-image')).toHaveJSProperty('naturalWidth', 128);
        await details.getByRole('button', { name: 'Edit', exact: true }).click();
        await expect(restored.locator('.layer-name')).toHaveCount(2);
        await expect(restored.getByRole('slider', { name: 'Brightness', exact: true })).toHaveValue('50');
        await restored.locator('.layer-name').filter({ hasText: 'Overlay.png' }).click();
        await expect(restored.getByRole('slider', { name: 'Overlay.png opacity', exact: true })).toHaveValue('100');
        await restored.getByRole('slider', { name: 'Brightness', exact: true }).press('ArrowRight');
        await restored.getByRole('button', { name: 'Save changes', exact: true }).click();
        await expect(restored.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
        await restored.reload();
        await restored.getByRole('button', { name: `Open image: ${prompt}`, exact: true }).click();
        await restored.getByRole('dialog', { name: 'Image details' }).getByRole('button', { name: 'Edit', exact: true }).click();
        await expect(restored.locator('.layer-name')).toHaveCount(2);
        await expect(restored.getByRole('slider', { name: 'Brightness', exact: true })).toHaveValue('51');
        await restored.screenshot({ path: testInfo.outputPath('restored-editable-copy.png'), fullPage: true });
    } finally {
        await restoredContext.close();
    }
});

test('ZIP keeps encoded references and raster layers intact through Generate replay', async ({ browser, page, baseURL }, testInfo) => {
    test.slow(); // Generate, edit, export and replay in two fresh browser profiles.
    const provider = 'https://generativelanguage.googleapis.com/**';
    const response = { candidates: [{ content: { parts: [{ inlineData: { data: fixture.toString('base64') } }] } }] };
    async function openApp(target: Page) {
        await blockExternalRequests(target, baseURL);
        await target.route(provider, route => route.fulfill({ json: response }));
        await target.addInitScript(() => localStorage.setItem('aura_google_api_key', JSON.stringify('synthetic-key')));
        await target.goto('/');
    }

    await openApp(page);
    const [jpeg, webp] = (await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 32;
        const drawing = canvas.getContext('2d')!;
        drawing.fillStyle = '#339966';
        drawing.fillRect(0, 0, 32, 32);
        return ['image/jpeg', 'image/webp'].map(type => canvas.toDataURL(type).split(',')[1]);
    })).map(base64 => Buffer.from(base64, 'base64'));
    await page.getByLabel('Image model', { exact: true }).selectOption('nano-banana-pro');
    await page.getByLabel('Add reference images').setInputFiles([
        // A mislabeled upload must not propagate into either the archive or replay assets.
        { name: 'green.png', mimeType: 'image/png', buffer: jpeg },
        { name: 'squares.png', mimeType: 'image/png', buffer: fixture },
    ]);
    await page.getByLabel('Prompt', { exact: true }).fill(prompt);
    await page.getByRole('button', { name: 'Generate image', exact: true }).click();
    await page.getByRole('button', { name: 'Save to Archive', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Saved to Archive', exact: true })).toBeDisabled();
    await page.getByRole('navigation').getByRole('button', { name: 'Archive', exact: true }).click();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByLabel('Add image layers').setInputFiles({ name: 'green.webp', mimeType: 'image/webp', buffer: webp });
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await page.getByRole('button', { name: `Select image: ${prompt}` }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download as ZIP' }).click();
    const path = testInfo.outputPath('encoded-images.zip');
    await (await download).saveAs(path);
    const bytes = await readFile(path);
    const zip = await JSZip.loadAsync(bytes);
    const manifest: ArchiveManifest = JSON.parse(await zip.file('archive-manifest.json')!.async('text'));
    const image = manifest.images[0];
    const layer = image.layerStack!.layers.find(layer => layer.kind === 'uploaded');
    if (!layer || !('assetFileName' in layer)) throw new Error('Missing uploaded layer');
    const [photo, squares] = image.references;
    const [savedInput] = zip.file(/-local-reference-1\.[^.]+$/);
    for (const [file, extension, signature, original] of [
        [savedInput.name, /\.jpe?g$/, /^ffd8ff/, jpeg],
        [photo.fileName, /\.jpe?g$/, /^ffd8ff/, jpeg],
        [squares.fileName, /\.png$/, /^89504e470d0a1a0a/, fixture],
        [layer.assetFileName, /\.webp$/, /^52494646.{8}57454250/, webp],
    ] as const) {
        const content = await zip.file(file)!.async('nodebuffer');
        expect(content.toString('hex')).toMatch(signature);
        expect(content).toEqual(original);
        expect.soft(file).toMatch(extension);
    }

    for (const format of ['current', 'legacy']) {
        let input: Uint8Array = bytes;
        if (format === 'legacy') {
            // Previous exporters used .png for every reference and raster layer.
            function renameAsPng(file: string, data: Buffer) {
                const name = file.replace(/\.[^.]+$/, '.png');
                zip.remove(file).file(name, data);
                return name;
            }
            photo.fileName = renameAsPng(photo.fileName, jpeg);
            layer.assetFileName = renameAsPng(layer.assetFileName, webp);
            zip.file('archive-manifest.json', JSON.stringify(manifest));
            const lineage = await zip.file('lineage-manifest.json')!.async('text');
            zip.file('lineage-manifest.json', lineage.replaceAll('"image/jpeg"', '"image/png"'));
            input = await zip.generateAsync({ type: 'nodebuffer' });
        }
        const restored = await browser.newPage({ baseURL, serviceWorkers: 'block' });
        try {
            await openApp(restored);
            const summary = await importArchive(restored, input);
            expect(summary.missingAssetFiles).toEqual([]);
            await restored.reload();
            const archive = restored.getByRole('navigation').getByRole('button', { name: 'Archive', exact: true });
            const open = restored.getByRole('button', { name: `Open image: ${prompt}` });
            await archive.click();
            await restored.getByRole('button', { name: 'Edit', exact: true }).click();
            const thumbnail = restored.locator('.layer-row').filter({ hasText: 'green.webp' }).locator('img');
            expect.soft(await thumbnail.getAttribute('src')).toBe(`data:image/webp;base64,${webp.toString('base64')}`);
            await archive.click();
            await open.click();
            await restored.getByRole('button', { name: 'Load in Generate' }).click();
            await expect(restored.getByRole('button', { name: /Remove reference/ })).toHaveCount(2);
            const request = restored.waitForRequest(provider);
            await restored.getByRole('button', { name: 'Generate image', exact: true }).click();
            const parts: { inline_data?: { mime_type: string; data: string } }[] = (await request).postDataJSON().contents[0].parts;
            const references = parts.flatMap(part => part.inline_data ?? []);
            const metadata = references.map(({ mime_type, data }) => ({ mime_type, bytes: Buffer.byteLength(data, 'base64') }));
            await writeFile(testInfo.outputPath(`${format}-request.json`), JSON.stringify(metadata, null, 2));
            expect.soft(references).toEqual([
                { mime_type: 'image/jpeg', data: jpeg.toString('base64') },
                { mime_type: 'image/png', data: fixture.toString('base64') },
            ]);
        } finally {
            await restored.close();
        }
    }
});

const imageApi = 'https://api.openai.com/v1/images/*';

async function openMockGenerate(page: Page, baseURL: string | undefined) {
    await blockExternalRequests(page, baseURL);
    await page.route(imageApi, route => route.fulfill({ json: { data: [{ b64_json: fixture.toString('base64') }] } }));
    await page.addInitScript(() => localStorage.setItem('aura_openapi_key', JSON.stringify('synthetic-key')));
    await page.goto('/');
}

async function generateAndReadInputs(page: Page) {
    const sent = page.waitForRequest(imageApi);
    await page.getByRole('button', { name: 'Generate image', exact: true }).click();
    const request = await sent;
    const endpoint = new URL(request.url()).pathname;
    const references: string[] = [];
    if (endpoint === '/v1/images/edits') {
        const form = await new Response(new Uint8Array(request.postDataBuffer() ?? []), {
            headers: { 'content-type': request.headers()['content-type'] },
        }).formData();
        for (const file of form.getAll('image[]')) {
            if (!(file instanceof File)) throw new Error('Expected a reference image');
            references.push(Buffer.from(await file.arrayBuffer()).toString('base64'));
        }
    }
    await expect(page.getByRole('img', { name: 'Generated result', exact: true })).toBeVisible();
    return { endpoint, references };
}

function png(name: string, buffer: Buffer) {
    return { name, mimeType: 'image/png', buffer };
}

async function saveAndReplaceReferences(page: Page, count: number, replacements: ReturnType<typeof png>[]) {
    await page.getByRole('button', { name: 'Save to Archive', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Saved to Archive', exact: true })).toBeDisabled();
    await page.getByRole('navigation').getByRole('button', { name: 'Archive', exact: true }).click();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByText('AI transform', { exact: true }).click();
    const editor = page.locator('fieldset');
    for (let index = count; index > 0; index--) {
        await editor.getByRole('button', { name: `Remove reference ${index}` }).click();
    }
    await expect(editor.getByRole('button', { name: /Remove reference/ })).toHaveCount(0);
    await editor.getByLabel('Add reference images').setInputFiles(replacements);
    await expect(editor.getByRole('button', { name: /Remove reference/ })).toHaveCount(replacements.length);
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
}

test('text-only generation stays text-only after adding an Editor reference', async ({ page, baseURL }, testInfo) => {
    await openMockGenerate(page, baseURL);
    await page.getByLabel('Image model', { exact: true }).selectOption(OPENAI_IMAGE_MODEL);
    await page.getByLabel('Prompt', { exact: true }).fill(prompt);
    const original = await generateAndReadInputs(page);
    expect(original).toEqual({ endpoint: '/v1/images/generations', references: [] });
    await saveAndReplaceReferences(page, 0, [png('later.png', fixture)]);
    await page.getByRole('button', { name: `Open image: ${prompt}` }).click();
    await page.getByRole('button', { name: 'Load in Generate' }).click();
    const replay = await generateAndReadInputs(page);
    await writeFile(testInfo.outputPath('requests.json'), JSON.stringify({ original, replay }, null, 2));
    expect(replay).toEqual(original);
});

test('ordered generation references survive an Editor overwrite and ZIP transfer', async ({ browser, page, baseURL }, testInfo) => {
    test.slow();
    await openMockGenerate(page, baseURL);
    const [red, blue, green] = (await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 32;
        const drawing = canvas.getContext('2d')!;
        return ['red', 'blue', 'green'].map(color => {
            drawing.fillStyle = color;
            drawing.fillRect(0, 0, 32, 32);
            return canvas.toDataURL().split(',')[1];
        });
    })).map(encoded => Buffer.from(encoded, 'base64'));
    await page.getByLabel('Image model', { exact: true }).selectOption(OPENAI_IMAGE_MODEL);
    await page.getByLabel('Prompt', { exact: true }).fill(prompt);
    await page.getByLabel('Add reference images').setInputFiles([png('red.png', red), png('blue.png', blue)]);
    const original = await generateAndReadInputs(page);
    expect(original).toEqual({ endpoint: '/v1/images/edits', references: [red.toString('base64'), blue.toString('base64')] });
    await saveAndReplaceReferences(page, 2, [png('green.png', green), png('squares.png', fixture)]);
    await page.getByRole('button', { name: `Select image: ${prompt}` }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download as ZIP' }).click();
    const path = testInfo.outputPath('overwritten.zip');
    await (await download).saveAs(path);

    const restored = await browser.newPage({ baseURL, serviceWorkers: 'block' });
    try {
        await openMockGenerate(restored, baseURL);
        const bytes = await readFile(path);
        const summary = await importArchive(restored, bytes);
        expect(summary.missingAssetFiles).toEqual([]);

        // Reimport the same archive with one of its original generation inputs missing.
        const zip = await JSZip.loadAsync(bytes);
        const [firstInput] = zip.file(/-local-reference-1\.png$/);
        expect(await firstInput.async('nodebuffer')).toEqual(red);
        zip.remove(firstInput.name);
        const partial = await zip.generateAsync({ type: 'uint8array' });
        await writeFile(testInfo.outputPath('partial.zip'), partial);
        const reimport = await importArchive(restored, partial, 'reimport');
        expect(reimport.missingAssetFiles).toEqual([firstInput.name]);
        await restored.reload();
        await restored.getByRole('navigation').getByRole('button', { name: 'Archive', exact: true }).click();
        await restored.getByRole('button', { name: `Open image: ${prompt}` }).click();
        await restored.getByRole('button', { name: 'Load in Generate' }).click();
        await expect(restored.getByRole('heading', { name: 'Generate', exact: true })).toBeVisible();
        const replay = await generateAndReadInputs(restored);
        await writeFile(testInfo.outputPath('requests.json'), JSON.stringify({ original, replay }, null, 2));
        expect(replay).toEqual(original);
    } finally {
        await restored.close();
    }
});

for (const [source, metadata] of Object.entries({
    'recovered legacy step': { referenceImages: { count: 1, ids: ['old:reference:0'] } },
    'legacy overwrite': { referenceCount: 1 },
    'missing ZIP file': { referenceCount: 1, localRunInputs: { kind: 'generation', references: [{ fileName: 'missing.png', mimeType: 'image/png' }] } },
    'empty snapshot': { localRunInputs: { kind: 'generation', references: [] } },
})) {
    test(`missing original generation inputs leave the unsaved session intact (${source})`, async ({ page, baseURL }, testInfo) => {
        await openMockGenerate(page, baseURL);
        const zip = new JSZip();
        zip.file('aura-old.png', fixture).file('replacement.png', fixture);
        zip.file('archive-manifest.json', JSON.stringify({ version: 1, images: [{
            id: 'old', prompt, timestamp: '2026-01-01', quality: 'high', aspectRatio: '1024x1024', background: 'auto',
            references: [{ fileName: 'replacement.png' }],
        }] }));
        zip.file('lineage-manifest.json', JSON.stringify({ version: 1, steps: [
            { id: 'original', archiveImageId: 'old', stepType: 'reference-generation', timestamp: '2026-01-01', metadata },
            ...(source === 'recovered legacy step' ? [] : [
                { id: 'changed', archiveImageId: 'old', stepType: 'overwrite', timestamp: '2026-01-02', parentStepId: 'original', metadata: {} },
            ]),
        ] }));
        await importArchive(page, await zip.generateAsync({ type: 'uint8array' }));
        await page.reload();
        await page.getByLabel('Prompt', { exact: true }).fill('Keep this draft');
        await page.getByLabel('Add reference images').setInputFiles([png('a.png', fixture), png('b.png', fixture)]);
        await generateAndReadInputs(page);
        const nav = page.getByRole('navigation');
        await nav.getByRole('button', { name: 'Archive', exact: true }).click();
        await page.getByRole('button', { name: `Open image: ${prompt}` }).click();
        await page.getByRole('button', { name: 'Load in Generate' }).click();
        await page.getByRole('dialog', { name: 'Replace unsaved results?' }).getByRole('button', { name: 'Continue' }).click();
        await expect(page.getByText('The reference inputs for this step are unavailable')).toBeVisible();
        await page.reload();
        await nav.getByRole('button', { name: 'Generate', exact: true }).click();
        await expect(page.getByLabel('Prompt', { exact: true })).toHaveValue('Keep this draft');
        await expect(page.getByRole('button', { name: /Remove reference/ })).toHaveCount(2);
        await expect(page.getByRole('button', { name: 'Save to Archive', exact: true })).toBeEnabled();
        await page.screenshot({ path: testInfo.outputPath('retained-session.png') });
    });
}
