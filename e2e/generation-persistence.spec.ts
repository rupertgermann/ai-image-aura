import { readFile, writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import JSZip from 'jszip';
import type { LineageManifest } from '../src/archive/ArchiveManifest';

const fixture = await readFile(new URL('./fixtures/four-colors.png', import.meta.url));
const squares = `data:image/png;base64,${fixture.toString('base64')}`;
const dot = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test.beforeEach(async ({ context, page, baseURL }) => {
    await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
    await page.goto('/');
    await page.evaluate(() => localStorage.setItem('aura_openapi_key', JSON.stringify('synthetic-key')));
});

test('a batch replaces the legacy result, preserves saved slots and stays cleared after reload', async ({ page }, testInfo) => {
    await page.evaluate(async (url) => {
        const path = '/src/services/StorageService.ts';
        const { storage } = await import(path);
        await storage.save('generate_current_result', url);
        await storage.save('generate_current_result_references', JSON.stringify([url]));
    }, dot);
    await page.reload();
    await expect(page.getByAltText('Generated result', { exact: true })).toHaveJSProperty('naturalWidth', 1);

    await page.route('https://api.openai.com/v1/images/edits', route => route.fulfill({
        json: { data: [squares, dot].map(url => ({ b64_json: url.split(',')[1] })) },
    }));
    await page.getByLabel('Add reference images').setInputFiles({ name: 'squares.png', mimeType: 'image/png', buffer: fixture });
    await page.getByLabel('Prompt', { exact: true }).fill('Replace old result');
    await page.getByLabel('BATCH SIZE', { exact: true }).selectOption('2');
    await page.getByRole('button', { name: 'Generate 2 images', exact: true }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Save all', exact: true })).toBeEnabled();

    const resultKeys = () => page.evaluate(async () => {
        const path = '/src/services/StorageService.ts';
        const { storage } = await import(path);
        return (await storage.listKeys()).filter((key: string) => key.startsWith('generate_current_'));
    });
    expect(await resultKeys()).toEqual(['generate_current_batch']);
    const secondSlot = page.locator('.result-slot-card').filter({ has: page.getByAltText('Generated result 2') });
    await secondSlot.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Save all', exact: true })).toBeEnabled();
    await page.reload();
    await expect(page.getByAltText('Generated result 1')).toHaveJSProperty('naturalWidth', 128);
    await expect(page.getByAltText('Generated result 2')).toHaveJSProperty('naturalWidth', 1);
    await expect(secondSlot.getByRole('button', { name: 'Saved', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath('partially-saved-batch.png') });
    await page.getByRole('button', { name: 'Clear results', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Clear results', exact: true }).click();
    await expect.poll(resultKeys).toEqual([]);
    await page.reload();
    await expect(page.getByLabel('Prompt', { exact: true })).toHaveValue('Replace old result');
    await expect(page.getByAltText(/^Generated result/)).toHaveCount(0);
});

test('an exported Autopilot run replays each iteration from current and legacy ZIPs', async ({ browser, page, baseURL }, testInfo) => {
    test.slow(); // Generate, export and restore in two fresh browser profiles.
    const images = [dot, squares];
    let iteration = 0;
    await page.route('https://api.openai.com/v1/images/generations', route => route.fulfill({
        json: { data: [{ b64_json: images[iteration++].split(',')[1] }] },
    }));
    await page.route('https://api.openai.com/v1/responses', route => route.fulfill({
        json: { output_text: route.request().postData()?.includes('satisfaction-evaluator.v2')
            ? JSON.stringify({ score: iteration === 1 ? 10 : 100, feedback: ['Add more squares'] })
            : 'Four squares' },
    }));
    await page.reload();
    await page.getByRole('button', { name: 'Autopilot', exact: true }).click();
    await page.getByLabel('Starting prompt', { exact: true }).fill('One square');
    await page.getByLabel('Goal', { exact: true }).fill('Four colorful squares');
    await page.getByRole('button', { name: 'Run Autopilot', exact: true }).click();
    await page.getByRole('button', { name: 'Confirm Run', exact: true }).click();
    await expect(page.getByText('Best Autopilot Result: iteration 2', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Save to Archive', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Saved to Archive', exact: true })).toBeDisabled();
    await page.getByRole('navigation').getByRole('button', { name: 'Archive', exact: true }).click();
    await page.getByRole('button', { name: 'Select image: Four squares', exact: true }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download as ZIP', exact: true }).click();
    const archive = await download;
    const bytes = await readFile(await archive.path());
    const zip = await JSZip.loadAsync(bytes);
    const file = 'lineage-manifest.json';
    const manifest: LineageManifest = JSON.parse(await zip.file(file)!.async('text'));
    await writeFile(testInfo.outputPath(file), JSON.stringify(manifest, null, 2));
    const steps = manifest.steps.filter(step => step.stepType === 'autopilot-iteration');
    expect(steps.map(step => step.metadata.replayImage)).toEqual(images.map(dataUrl => ({ dataUrl })));
    for (const step of steps) expect(step.metadata).not.toHaveProperty('outputImageDataUrl');

    for (const format of ['current', 'legacy']) {
        let input: Uint8Array = bytes;
        if (format === 'legacy') {
            steps.forEach(({ metadata }, index) => {
                metadata.outputImageDataUrl = images[index];
                delete metadata.replayImage;
            });
            zip.file(file, JSON.stringify(manifest));
            input = await zip.generateAsync({ type: 'uint8array' });
        }
        const restored = await browser.newPage({ baseURL, serviceWorkers: 'block' });
        try {
            await restored.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
            await restored.goto('/');
            const summary = await restored.evaluate(async (data) => {
                const transfer = '/src/archive/ArchiveTransfer.ts';
                const archive = '/src/archive/ArchiveStore.ts';
                const lineage = '/src/lineage/LineageStore.ts';
                const { importArchiveZip } = await import(transfer);
                const { archiveStore } = await import(archive);
                const { lineageStore } = await import(lineage);
                return importArchiveZip(new Uint8Array(data), { archiveStore, lineageStore });
            }, Array.from(input));
            expect(summary.importedStepIds).toEqual(manifest.steps.map(step => step.id));
            await restored.reload();
            await restored.getByRole('navigation').getByRole('button', { name: 'Archive', exact: true }).click();
            await restored.getByRole('button', { name: 'Open image: Four squares', exact: true }).click();
            const details = restored.getByRole('dialog', { name: 'Image details' });
            for (const [index, url] of images.entries()) {
                await details.getByText(`Iteration ${index + 1} · Score ${index === 0 ? 10 : 100}`, { exact: true }).click();
                await expect(details.locator('.modal-image')).toHaveCount(1);
                await expect(details.locator('.modal-image')).toHaveAttribute('src', url);
            }
            await details.screenshot({ path: testInfo.outputPath(`${format}-replay.png`) });
        } finally {
            await restored.close();
        }
    }
});
