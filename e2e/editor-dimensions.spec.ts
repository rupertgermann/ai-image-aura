import { readFile, writeFile } from 'node:fs/promises';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { blockExternalRequests } from './fixtures/isolatedRoutes';
import JSZip from 'jszip';
import { parseArchiveManifest } from '../src/archive/ArchiveManifest';

const landscape = { width: 1536, height: 1024 };

test.beforeEach(async ({ context, page, baseURL }) => {
    await blockExternalRequests(context, baseURL);
    await page.goto('/');
});

async function landscapePng(page: Page) {
    return page.evaluate(({ width, height }) => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const drawing = canvas.getContext('2d')!;
        drawing.fillStyle = 'teal';
        drawing.fillRect(0, 0, width, height);
        return canvas.toDataURL();
    }, landscape);
}

async function editAndCheckDimensions(page: Page, testInfo: TestInfo, prompt: string) {
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const readExport = async (stage: string) => {
        await button(`Select image: ${prompt}`).click();
        const download = page.waitForEvent('download');
        await button('Download as ZIP').click();
        const zip = await JSZip.loadAsync(await readFile(await (await download).path()));
        const manifest = parseArchiveManifest(JSON.parse(await zip.file('archive-manifest.json')!.async('text')));
        const [record] = manifest.images;
        const png = await zip.file(record.imageFileName!)!.async('nodebuffer');
        await writeFile(testInfo.outputPath(stage + '.png'), png);
        return {
            pixels: { width: png.readUInt32BE(16), height: png.readUInt32BE(20) },
            archive: { width: record.width, height: record.height },
            aspectRatio: record.aspectRatio,
        };
    };

    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Archive', exact: true }).click();
    const before = await readExport('before');
    await button(`Open image: ${prompt}`).click();
    await expect(page.locator('.sidebar-grid').getByText('1536x1024', { exact: true })).toBeVisible();
    await page.getByRole('dialog', { name: 'Image details' }).getByRole('button', { name: 'Edit', exact: true }).click();
    await button('B&W').click();
    const canvas = await page.locator('.editor-stage').evaluate(stage => ({ width: stage.clientWidth, height: stage.clientHeight }));
    await button('Save changes').click();
    await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
    await page.reload();
    const after = await readExport('after');
    await writeFile(testInfo.outputPath('dimensions.json'), JSON.stringify({ before, canvas, after }, null, 2));
    expect({ before, canvas, after }).toMatchObject({
        before: { pixels: landscape, archive: landscape },
        canvas: landscape,
        after: { pixels: landscape, archive: landscape },
    });
}

test('Auto preserves the returned landscape through a B&W overwrite and replay', async ({ page }, testInfo) => {
    const prompt = 'Teal landscape';
    const png = await landscapePng(page);
    await page.route('https://api.openai.com/v1/images/generations', route => route.fulfill({
        json: { size: '1536x1024', data: [{ b64_json: png.split(',')[1] }] },
    }));
    await page.evaluate(() => localStorage.setItem('aura_openapi_key', JSON.stringify('synthetic-key')));
    await page.reload();
    const size = page.getByLabel('SIZE', { exact: true });
    await size.selectOption('auto');
    await page.getByLabel('Prompt', { exact: true }).fill(prompt);
    await page.getByRole('button', { name: 'Generate image', exact: true }).click();
    await page.getByRole('button', { name: 'Save to Archive', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Saved to Archive', exact: true })).toBeDisabled();
    await size.selectOption('1024x1024');
    await editAndCheckDimensions(page, testInfo, prompt);
    await page.getByRole('button', { name: `Open image: ${prompt}`, exact: true }).click();
    await page.getByRole('button', { name: 'Load in Generate', exact: true }).click();
    await expect(size).toHaveValue('auto');
});

test('recovery without metadata preserves the landscape through a B&W overwrite', async ({ page }, testInfo) => {
    await page.evaluate(async (png) => {
        const path = '/src/services/StorageService.ts';
        const { storage }: typeof import('../src/services/StorageService') = await import(path);
        // A single orphan in a healthy archive is recoverable. A missing database is a separate failure.
        const dbPath = '/src/db/AuraPersistence.ts';
        const { initializeAuraPersistence }: typeof import('../src/db/AuraPersistence') = await import(dbPath);
        await initializeAuraPersistence();
        await storage.save('img_landscape', png);
    }, await landscapePng(page));
    await page.reload();
    await editAndCheckDimensions(page, testInfo, 'Recovered image');
});

for (const legacy of [
    { source: 'Auto', prompt: 'Older landscape', aspectRatio: 'auto', background: 'auto' },
    { source: 'recovered', prompt: 'Recovered image', aspectRatio: '1024x1024', background: 'transparent' },
]) {
    test(`older ${legacy.source} images with placeholder dimensions open at their natural size`, async ({ page }, testInfo) => {
        await page.evaluate(async ({ prompt, aspectRatio, background, url }) => {
            const path = '/src/archive/ArchiveStore.ts';
            const { archiveStore }: typeof import('../src/archive/ArchiveStore') = await import(path);
            await archiveStore.save({
                prompt, url, width: 1024, height: 1024, aspectRatio, quality: 'high', background,
            });
        }, { ...legacy, url: await landscapePng(page) });
        await page.reload();
        await editAndCheckDimensions(page, testInfo, legacy.prompt);
    });
}
