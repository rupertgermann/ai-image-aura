import { readFile, writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { blockExternalRequests } from './fixtures/isolatedRoutes';
import JSZip from 'jszip';
import type { LineageManifest } from '../src/archive/ArchiveManifest';

const fixture = await readFile(new URL('./fixtures/four-colors.png', import.meta.url));
const squares = `data:image/png;base64,${fixture.toString('base64')}`;
const dot = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test.beforeEach(async ({ context, page, baseURL }) => {
    await blockExternalRequests(context, baseURL);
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
            await blockExternalRequests(restored, baseURL);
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

test('Archive transfers protect a partially saved batch through reload, download and save', async ({ page }, testInfo) => {
    await page.route('https://api.openai.com/v1/images/generations', route => route.fulfill({
        json: { data: [{ b64_json: dot.split(',')[1] }] },
    }));
    await page.route('https://api.openai.com/v1/images/edits', route => route.fulfill({
        json: { data: [dot, squares].map(url => ({ b64_json: url.split(',')[1] })) },
    }));
    await page.reload();
    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    const prompt = page.getByLabel('Prompt', { exact: true });
    const details = page.getByRole('dialog', { name: 'Image details' });
    const openSource = async (action: string) => {
        await nav.getByRole('button', { name: 'Archive', exact: true }).click();
        await page.getByRole('button', { name: 'Open image: Original', exact: true }).click();
        await details.getByRole('button', { name: action, exact: true }).click();
    };
    await prompt.fill('Original');
    await page.getByRole('button', { name: 'Generate image', exact: true }).click();
    await page.getByRole('button', { name: 'Save to Archive', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Saved to Archive', exact: true })).toBeDisabled();
    await openSource('Load in Generate');
    await expect(page.getByRole('heading', { name: 'Generate', exact: true })).toBeVisible();

    await prompt.fill('Two variations');
    await page.getByLabel('Add reference images').setInputFiles({ name: 'squares.png', mimeType: 'image/png', buffer: fixture });
    await page.getByLabel('BATCH SIZE', { exact: true }).selectOption('2');
    const generatePair = page.getByRole('button', { name: 'Generate 2 images', exact: true });
    const first = page.locator('.result-slot-card').filter({ has: page.getByAltText('Generated result 1') });
    const second = page.locator('.result-slot-card').filter({ has: page.getByAltText('Generated result 2') });
    const saveFirst = async () => {
        await generatePair.click();
        await first.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(first.getByRole('button', { name: 'Saved', exact: true })).toBeDisabled();
    };
    await saveFirst();
    const replaceReference = () => page.getByLabel('Add reference images').setInputFiles({
        name: 'dot.png', mimeType: 'image/png', buffer: Buffer.from(dot.split(',')[1], 'base64'),
    });
    const removeReference = page.getByRole('button', { name: 'Remove reference 1', exact: true });
    await removeReference.click();
    await replaceReference();
    const warning = page.getByRole('dialog', { name: 'Replace unsaved results?' });
    for (const action of ['Create Similar', 'Load in Generate', 'Fork from this step']) {
        await openSource(action);
        await expect(warning).toBeVisible();
        await warning.getByRole('button', { name: 'Keep results' }).click();
    }

    await page.reload();
    await nav.getByRole('button', { name: 'Generate', exact: true }).click();
    await expect(prompt).toHaveValue('Two variations');
    await expect(page.getByAltText('Reference 1', { exact: true })).toHaveJSProperty('naturalWidth', 1);
    await removeReference.click();
    await openSource('Create Similar');
    await warning.getByRole('button', { name: 'Keep results' }).click();
    await page.reload();
    await nav.getByRole('button', { name: 'Generate', exact: true }).click();
    await expect(first.getByRole('button', { name: 'Saved', exact: true })).toBeDisabled();
    await expect(removeReference).toHaveCount(0);
    const download = page.waitForEvent('download');
    await second.getByRole('button', { name: 'Download' }).click();
    const file = testInfo.outputPath('kept-result.png');
    await (await download).saveAs(file);
    expect(await readFile(file)).toEqual(fixture);
    await second.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('button', { name: 'All saved' })).toBeDisabled();
    await nav.getByRole('button', { name: 'Archive', exact: true }).click();
    const variations = page.getByRole('button', { name: 'Open image: Two variations', exact: true });
    await expect(variations).toHaveCount(2);
    await variations.first().click();
    await expect(details.locator('.modal-image')).toHaveJSProperty('naturalWidth', 128);
    await expect(details.getByText('From: Prompt: Original', { exact: true })).toBeVisible();
    await expect(details.getByAltText('Reference 1')).toHaveAttribute('src', squares);
    await page.keyboard.press('Escape');

    await nav.getByRole('button', { name: 'Generate', exact: true }).click();
    await replaceReference();
    await saveFirst();
    await removeReference.click();
    await page.getByLabel('Add reference images').setInputFiles({ name: 'squares.png', mimeType: 'image/png', buffer: fixture });
    await openSource('Create Similar');
    await warning.getByRole('button', { name: 'Continue' }).click();
    await expect(prompt).toHaveValue('Original');
    await page.reload();
    await expect(prompt).toHaveValue('Original');
    await expect(page.getByAltText(/^Generated result/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Remove reference/ })).toHaveCount(0);
});

test('Generate keeps the draft usable at storage quota and resumes saving after space is freed', async ({ page }, testInfo) => {
    await page.route('https://api.openai.com/v1/images/generations', route => route.fulfill({
        json: { data: [{ b64_json: squares.split(',')[1] }] },
    }));
    await page.reload();
    const prompt = page.getByLabel('Prompt', { exact: true });
    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    await prompt.fill('Four squares');
    await page.getByRole('button', { name: 'Generate image', exact: true }).click();
    await page.getByRole('button', { name: 'Save to Archive', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Saved to Archive', exact: true })).toBeDisabled();

    await page.evaluate(() => {
        // Leave fewer than 16 characters available without assuming an exact quota.
        let used = 0;
        for (let size = 8 * 1024 * 1024; size >= 16; size /= 2) {
            try {
                localStorage.setItem('test-filler', 'x'.repeat(used + size));
                used += size;
            } catch (error) {
                if (!(error instanceof DOMException && error.name === 'QuotaExceededError')) throw error;
            }
        }
    });
    const edit = 'Four squares on a pale blue background';
    await prompt.fill(edit);
    const warning = page.getByRole('alert').filter({ hasText: /draft.*reload/i });
    await expect(warning).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('draft-quota-warning.png') });
    await nav.getByRole('button', { name: 'Archive', exact: true }).click();
    await page.getByRole('button', { name: 'Open image: Four squares', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Image details' }).locator('.modal-image')).toHaveJSProperty('naturalWidth', 128);
    await page.keyboard.press('Escape');
    await nav.getByRole('button', { name: 'Generate', exact: true }).click();
    await expect(prompt).toHaveValue(edit);
    await expect(warning).toBeVisible();

    await page.evaluate(() => localStorage.removeItem('test-filler'));
    const recovered = edit + ' with a gold border';
    await prompt.fill(recovered);
    await expect(warning).toBeHidden();
    await page.reload();
    await expect(prompt).toHaveValue(recovered);
    await expect(warning).toBeHidden();
    await page.screenshot({ path: testInfo.outputPath('draft-recovered.png') });
});
