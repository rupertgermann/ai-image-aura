import { readFile, writeFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { expect, test } from '@playwright/test';
import { observeArchiveReads } from '../scripts/archive-read-probe';

test('Generate leaves 300 archived images on disk until Archive needs them', async ({ context, page, baseURL }, testInfo) => {
    test.setTimeout(90_000);
    await context.route('**/*', (route) => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
    await page.goto('/');
    const fixture = await page.evaluate(async () => {
        const path = '/scripts/performance-fixture.ts';
        return (await import(path)).seed();
    });
    await page.addInitScript(observeArchiveReads);
    const measure = async (stage: string) => {
        const reads = await page.evaluate(() => window.archiveReads.splice(0));
        const totals = { count: reads.length, characters: reads.reduce((n, read) => n + read.characters, 0) };
        await writeFile(testInfo.outputPath(stage + '.json'), JSON.stringify({ fixture, totals, reads }, null, 2));
        return { totals, keys: reads.map(({ key }) => key) };
    };

    await page.reload({ waitUntil: 'networkidle' });
    const navigation = page.getByRole('navigation', { name: 'Main navigation' });
    await expect(navigation.getByRole('button', { name: 'Generate' })).toHaveAttribute('aria-current', 'page');
    expect(await page.evaluate(() => localStorage.getItem('editor_image_id'))).toBeNull();
    await page.waitForFunction(() => window.archiveScanned);
    expect((await measure('generate-startup')).totals).toEqual({ count: 0, characters: 0 });

    await navigation.getByRole('button', { name: 'Archive' }).click();
    await expect(page.getByText('300 of 300 images')).toBeVisible();
    const card = page.locator('.image-card').first();
    await expect(card.locator('.card-image')).toHaveJSProperty('naturalWidth', 1024);
    const visiblePreviews = await page.locator('.card-open').evaluateAll((buttons) =>
        buttons.flatMap((button, index) => button.getBoundingClientRect().top <= innerHeight ? [`img_perf-${index}`] : []));
    const previews = await measure('archive-previews');
    expect(previews.keys).toContain('img_perf-0');
    expect(previews.keys.filter((key) => !visiblePreviews.includes(key))).toEqual([]);

    await card.getByTitle('Add to favorites').click();
    await card.getByRole('button', { name: 'Select image: Performance layered image' }).click();
    await page.getByRole('button', { name: 'Favorites', exact: true }).click();
    await expect(page.getByText('1 of 300 images')).toBeVisible();
    await page.getByRole('searchbox').fill('unrelated');
    await expect(page.getByText('(1 hidden by filters)')).toBeVisible();
    await expect(page.locator('.image-card')).toHaveCount(0);
    const filtering = await measure('filtering');
    expect(filtering.keys.filter((key) => !visiblePreviews.includes(key))).toEqual([]);

    const selectedAssets = ['img_perf-0', 'ref_perf-0_0', 'layer_perf-0_base',
        'layer_perf-0_layer-1', 'layer_perf-0_layer-2', 'layer_perf-0_layer-3'];
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download as ZIP' }).click();
    const download = await downloading;
    await download.saveAs(testInfo.outputPath('selection.zip'));
    const zip = await JSZip.loadAsync(await readFile(await download.path()));
    expect((await measure('export')).keys.sort()).toEqual([...selectedAssets].sort());
    const original = await zip.file('aura-perf-0.png')!.async('nodebuffer');
    for (const suffix of ['reference-0', 'layer-base', 'layer-layer-1', 'layer-layer-2', 'layer-layer-3']) {
        const asset = await zip.file('aura-perf-0-' + suffix + '.png')!.async('nodebuffer');
        expect(asset.equals(original)).toBe(true);
    }
    await page.getByRole('searchbox').fill('layered');
    await card.getByRole('button', { name: 'Open image: Performance layered image' }).click();
    const details = page.getByRole('dialog', { name: 'Image details' });
    await expect(details.getByRole('img', { name: 'Reference 1' })).toHaveJSProperty('naturalWidth', 1024);
    await details.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.locator('.layer-name')).toHaveCount(4);
    expect((await measure('editor')).keys.every((key) => selectedAssets.includes(key))).toBe(true);
    await page.reload();
    await expect(page.locator('.layer-name')).toHaveCount(4);
    expect((await measure('restored-editor')).keys.sort()).toEqual([...selectedAssets].sort());
});

test('Archive recovers orphan previews and opens an inline ancestor from image details', async ({ context, page, baseURL }, testInfo) => {
    await context.route('**/*', (route) => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
    await page.goto('/', { waitUntil: 'networkidle' });
    await page.evaluate(async () => {
        const persistence = '/src/db/AuraPersistence.ts';
        const storagePath = '/src/services/StorageService.ts';
        const lineagePath = '/src/lineage/LineageStore.ts';
        const { archiveMetadataPort }: typeof import('../src/db/AuraPersistence') = await import(persistence);
        const { storage }: typeof import('../src/services/StorageService') = await import(storagePath);
        const { lineageStore }: typeof import('../src/lineage/LineageStore') = await import(lineagePath);
        const canvas = document.createElement('canvas');
        const png = (width: number) => {
            canvas.width = canvas.height = width;
            return canvas.toDataURL();
        };
        const base = { quality: 'high', aspectRatio: 'auto', background: 'auto', referenceIds: [] };
        await archiveMetadataPort.save({ ...base, id: 'legacy', storedUrl: png(32), prompt: 'Old drawing', timestamp: '2025-01-01' });
        await archiveMetadataPort.save({ ...base, id: 'new', storedUrl: 'new', prompt: 'New drawing', timestamp: '2025-02-01' });
        await archiveMetadataPort.save({ ...base, id: 'lost', storedUrl: 'lost', prompt: 'Missing drawing', timestamp: '2025-03-01' });
        await storage.save('img_new', png(64));
        await storage.save('img_orphan', png(96));
        await lineageStore.save({ id: 'original', archiveImageId: 'legacy', stepType: 'generation', parentStepId: null, timestamp: '2025-01-01', metadata: {} });
        await lineageStore.save({ id: 'copy', archiveImageId: 'new', stepType: 'save-as-copy', parentStepId: 'original', timestamp: '2025-02-01', metadata: {} });
    });
    await page.reload();
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Archive' }).click();
    await expect(page.getByText('3 of 3 images')).toBeVisible();
    await expect(page.getByRole('img', { name: 'Recovered image' })).toHaveJSProperty('naturalWidth', 96);
    await expect(page.getByRole('img', { name: 'Old drawing' })).toHaveJSProperty('naturalWidth', 32);
    await page.getByRole('button', { name: 'Open image: New drawing' }).click();
    const dialog = page.getByRole('dialog', { name: 'Image details' });
    await expect(dialog.locator('.modal-image')).toHaveJSProperty('naturalWidth', 64);
    await dialog.locator('.lineage-select').first().click();
    await expect(dialog.locator('.modal-image:visible').last()).toHaveJSProperty('naturalWidth', 32);
    const downloading = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Download' }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe('aura-legacy.png');
    await download.saveAs(testInfo.outputPath('legacy-ancestor.png'));
});
