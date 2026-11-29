import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

const imageBase64 = readFileSync(new URL('./fixtures/four-colors.png', import.meta.url)).toString('base64');
const prompt = 'Keep the completed Autopilot image';

test('the Autopilot summary follows its result when runs fail or replace it', async ({ page, context, baseURL }, testInfo) => {
    let failImage = false;
    let firstRun = true;
    let imageRequests = 0;
    let evaluations = 0;
    const refinementRequests: string[] = [];
    const bestFeedback = 'Sharpen the square edges.';
    let releaseImage = () => {};
    const imageReady = new Promise<void>((resolve) => { releaseImage = resolve; });
    await context.route('**/*', async (route) => {
        const url = route.request().url();
        if (url === 'https://api.openai.com/v1/images/generations') {
            if (failImage) await route.fulfill({ status: 429, json: { error: { message: 'Synthetic image quota exceeded' } } });
            else {
                if (firstRun && ++imageRequests === 3) await imageReady;
                await route.fulfill({ json: { data: [{ b64_json: imageBase64 }] } });
            }
        } else if (url === 'https://api.openai.com/v1/responses') {
            const request = route.request();
            const evaluation = request.postData()?.includes('satisfaction-evaluator.v2');
            if (evaluation && firstRun) {
                expect(request.postDataJSON().input[1].content[0].text).toContain(`Starting prompt:\n${prompt}`);
            }
            if (!evaluation && firstRun) {
                refinementRequests.push(request.postDataJSON().input[1].content[0].text);
            }
            const outputText = evaluation
                ? JSON.stringify({ score: firstRun ? (++evaluations === 1 ? 80 : 20) : 100, feedback: [evaluations === 1 ? bestFeedback : 'Restore the missing square.'] })
                : 'Four colorful squares';
            await route.fulfill({ json: { output_text: outputText } });
        } else if (new URL(url).origin === baseURL) {
            await route.continue();
        } else {
            await route.abort();
        }
    });

    await page.goto('/');
    const navigation = page.getByRole('navigation', { name: 'Main navigation' });
    await navigation.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByLabel('OpenAI API Key', { exact: true }).fill('synthetic-provider-key');
    await page.locator('section').filter({ has: page.getByRole('heading', { name: 'OpenAI API Key', exact: true }) })
        .getByRole('button', { name: 'Save key', exact: true }).click();
    await navigation.getByRole('button', { name: 'Generate', exact: true }).click();
    const autopilot = page.getByRole('button', { name: 'Autopilot', exact: true });
    const run = page.getByRole('button', { name: 'Run Autopilot', exact: true });
    const confirm = page.getByRole('button', { name: 'Confirm Run', exact: true });
    const replace = page.getByRole('button', { name: 'Continue', exact: true });
    const summary = page.getByText('Best Autopilot Result: iteration 1', { exact: true });
    const result = page.getByRole('img', { name: 'Generated result', exact: true });
    await autopilot.click();
    await page.getByLabel('Starting prompt', { exact: true }).fill(prompt);
    await page.getByLabel('Goal', { exact: true }).fill('Keep four colored squares');
    await page.getByLabel('Max iterations', { exact: true }).fill('3');
    await run.click();
    await confirm.click();
    try {
        await expect(page.getByText('Autopilot candidate: iteration 2 Autopilot is evaluating and refining this run.', { exact: true })).toBeVisible();
        await expect(page.locator('.autopilot-thumbnail.best').getByAltText('Autopilot iteration 1', { exact: true })).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath('live-candidate-and-best.png') });
    } finally {
        releaseImage();
    }
    await expect(summary).toBeVisible();
    const bestRefinement = `Goal:\nKeep four colored squares\n\nCurrent prompt:\n${prompt}\n\nFeedback:\n- ${bestFeedback}`;
    expect(refinementRequests).toEqual([bestRefinement, bestRefinement]);
    await testInfo.attach('refinement-requests', { body: JSON.stringify(refinementRequests, null, 2), contentType: 'application/json' });
    firstRun = false;

    failImage = true;
    await run.click();
    await replace.click();
    await confirm.click();
    await expect(page.getByRole('alert')).toContainText('Synthetic image quota exceeded');
    await page.getByRole('dialog', { name: 'Generate error' }).getByRole('button', { name: 'Close' }).click();
    await expect(result).toBeVisible();
    await expect.soft(summary).toBeVisible({ timeout: 1500 });
    await page.getByRole('button', { name: 'Save to Archive', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Saved to Archive', exact: true })).toBeDisabled();
    await expect.soft(summary).toBeVisible({ timeout: 1500 });
    await page.screenshot({ path: testInfo.outputPath('retained-result-and-summary.png') });

    failImage = false;
    await run.click();
    await confirm.click();
    await expect(page.getByText('Best result selected from iteration 1.', { exact: true })).toBeVisible();
    await expect(summary).toBeVisible();
    await page.getByRole('button', { name: 'Single Shot', exact: true }).click();
    await page.getByLabel('Prompt', { exact: true }).fill('A new Single Shot result');
    await page.getByRole('button', { name: 'Generate image', exact: true }).click();
    await replace.click();
    await page.getByRole('button', { name: 'Save to Archive', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Saved to Archive', exact: true })).toBeDisabled();
    await autopilot.click();
    await expect(result).toBeVisible();
    await expect.soft(summary).toHaveCount(0, { timeout: 1500 });
    await expect.soft(page.getByText('Best result selected from iteration 1.', { exact: true })).toHaveCount(0, { timeout: 1500 });
    await page.screenshot({ path: testInfo.outputPath('single-shot-result.png') });
    await navigation.getByRole('button', { name: 'Archive', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Open image: A new Single Shot result', exact: true })).toBeVisible();
});

for (const failedIteration of [1, 2]) {
    test(`a failed evaluation on iteration ${failedIteration} leaves its image available to save`, async ({ page, context, baseURL }, testInfo) => {
        let generations = 0;
        let reasoningCalls = 0;
        const refinedPrompt = 'Refined colored squares';
        const latestImageBase64 = await page.evaluate(() => {
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 64;
            const drawing = canvas.getContext('2d');
            if (!drawing) throw new Error('Canvas unavailable');
            drawing.fillStyle = 'blue';
            drawing.fillRect(0, 0, 64, 64);
            return canvas.toDataURL().split(',')[1];
        });
        await context.route('**/*', async (route) => {
            const url = route.request().url();
            if (url === 'https://api.openai.com/v1/images/generations') {
                generations += 1;
                await route.fulfill({ json: { data: [{ b64_json: generations === 1 ? imageBase64 : latestImageBase64 }] } });
            } else if (url === 'https://api.openai.com/v1/responses') {
                reasoningCalls += 1;
                if (failedIteration === 2 && reasoningCalls < 3) {
                    await route.fulfill({ json: { output_text: reasoningCalls === 1
                        ? JSON.stringify({ score: 80, feedback: ['Improve the squares.'] })
                        : refinedPrompt } });
                } else {
                    await route.fulfill({ status: 429, json: { error: { message: 'Synthetic evaluation quota exceeded' } } });
                }
            } else if (new URL(url).origin === baseURL) {
                await route.continue();
            } else {
                await route.abort();
            }
        });
        await page.goto('/');
        const navigation = page.getByRole('navigation', { name: 'Main navigation' });
        await navigation.getByRole('button', { name: 'Settings', exact: true }).click();
        await page.getByLabel('OpenAI API Key', { exact: true }).fill('synthetic-provider-key');
        await page.locator('section').filter({ has: page.getByRole('heading', { name: 'OpenAI API Key', exact: true }) })
            .getByRole('button', { name: 'Save key', exact: true }).click();
        await navigation.getByRole('button', { name: 'Generate', exact: true }).click();
        await page.getByRole('button', { name: 'Autopilot', exact: true }).click();
        await page.getByLabel('Starting prompt', { exact: true }).fill(prompt);
        await page.getByLabel('Goal', { exact: true }).fill('Keep four colored squares');
        await page.getByRole('button', { name: 'Run Autopilot', exact: true }).click();
        await page.getByRole('button', { name: 'Confirm Run', exact: true }).click();
        await expect(page.getByRole('alert')).toBeVisible();
        await page.getByRole('dialog', { name: 'Generate error' }).getByRole('button', { name: 'Close' }).click();
        await expect(page.getByText('Latest Autopilot Result', { exact: true })).toBeVisible();
        const expectedWidth = failedIteration === 1 ? 128 : 64;
        const expectedPrompt = failedIteration === 1 ? prompt : refinedPrompt;
        await expect(page.getByRole('img', { name: 'Generated result', exact: true })).toHaveJSProperty('naturalWidth', expectedWidth);
        expect(generations).toBe(failedIteration);
        expect(reasoningCalls).toBe(failedIteration * 2 - 1);
        await page.reload();
        await expect(page.getByRole('img', { name: 'Generated result', exact: true })).toHaveJSProperty('naturalWidth', expectedWidth);
        await expect(page.getByLabel('Starting prompt', { exact: true })).toHaveValue(expectedPrompt);
        await page.getByRole('button', { name: 'Save to Archive', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Saved to Archive', exact: true })).toBeDisabled();
        await navigation.getByRole('button', { name: 'Archive', exact: true }).click();
        await expect(page.getByRole('button', { name: `Open image: ${expectedPrompt}`, exact: true })).toBeVisible();
        if (failedIteration === 2) {
            await page.getByRole('button', { name: `Open image: ${expectedPrompt}`, exact: true }).click();
            const details = page.getByRole('dialog', { name: 'Image details' });
            const earlierBest = details.locator('.lineage-entry').filter({ hasText: 'Iteration 1 · Score 80' });
            await earlierBest.locator('.lineage-select').click();
            await expect(details.getByRole('img', { name: /^Iteration 1 · score 80/ })).toHaveJSProperty('naturalWidth', 128);
        }
        await page.screenshot({ path: testInfo.outputPath('retained-autopilot-image.png'), fullPage: true });
    });
}

for (const batchSize of [1, 2]) {
    test(`a first image failure keeps all ${batchSize} prior results usable without reload`, async ({ page, context, baseURL }, testInfo) => {
        let failImage = false;
        await context.route('**/*', async (route) => {
            const url = route.request().url();
            if (url === 'https://api.openai.com/v1/images/generations') {
                if (failImage) await route.fulfill({ status: 429, json: { error: { message: 'Synthetic image quota exceeded' } } });
                else await route.fulfill({ json: { data: Array.from({ length: batchSize }, () => ({ b64_json: imageBase64 })) } });
            } else if (new URL(url).origin === baseURL) await route.continue();
            else await route.abort();
        });
        await page.goto('/');
        const navigation = page.getByRole('navigation', { name: 'Main navigation' });
        await navigation.getByRole('button', { name: 'Settings', exact: true }).click();
        await page.getByLabel('OpenAI API Key', { exact: true }).fill('synthetic-provider-key');
        await page.locator('section').filter({ has: page.getByRole('heading', { name: 'OpenAI API Key', exact: true }) })
            .getByRole('button', { name: 'Save key', exact: true }).click();
        await navigation.getByRole('button', { name: 'Generate', exact: true }).click();
        await page.getByLabel('Prompt', { exact: true }).fill('Prior usable result');
        await page.getByLabel('BATCH SIZE', { exact: true }).selectOption(String(batchSize));
        await page.getByRole('button', { name: batchSize === 1 ? 'Generate image' : 'Generate 2 images', exact: true }).click();
        await expect(page.getByRole('img', { name: /^Generated result/ })).toHaveCount(batchSize);
        failImage = true;
        await page.getByRole('button', { name: 'Autopilot', exact: true }).click();
        await page.getByLabel('Goal', { exact: true }).fill('A paper crane');
        await page.getByRole('button', { name: 'Run Autopilot', exact: true }).click();
        await page.getByRole('button', { name: 'Continue', exact: true }).click();
        await page.getByRole('button', { name: 'Confirm Run', exact: true }).click();
        await expect(page.getByRole('alert')).toContainText('Synthetic image quota exceeded');
        await page.getByRole('dialog', { name: 'Generate error' }).getByRole('button', { name: 'Close' }).click();
        await expect(page.getByRole('img', { name: /^Generated result/ })).toHaveCount(batchSize);
        await page.getByRole('button', { name: 'Use as reference', exact: true }).first().click();
        await expect(page.getByRole('button', { name: /Remove reference/ })).toHaveCount(1);
        await page.getByRole('button', { name: batchSize === 1 ? 'Save to Archive' : 'Save all', exact: true }).click();
        await expect(page.getByRole('button', { name: batchSize === 1 ? 'Saved to Archive' : 'All saved', exact: true })).toBeDisabled();
        await navigation.getByRole('button', { name: 'Archive', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Open image: Prior usable result', exact: true })).toHaveCount(batchSize);
        await page.screenshot({ path: testInfo.outputPath('prior-results-saved-after-failure.png'), fullPage: true });
    });
}

for (const failedIteration of [1, 2]) {
    test(`a lineage write failure on iteration ${failedIteration} keeps the paid image downloadable and saveable`, async ({ page, context, baseURL }, testInfo) => {
        let generations = 0;
        let reasoningCalls = 0;
        const refinedPrompt = 'Latest paid blue squares';
        const latestImageBase64 = await page.evaluate(() => {
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 64;
            const drawing = canvas.getContext('2d');
            if (!drawing) throw new Error('Canvas unavailable');
            drawing.fillStyle = 'blue';
            drawing.fillRect(0, 0, 64, 64);
            return canvas.toDataURL().split(',')[1];
        });
        await context.route('**/*', async (route) => {
            const url = route.request().url();
            if (url === 'https://api.openai.com/v1/images/generations') {
                generations += 1;
                await route.fulfill({ json: { data: [{ b64_json: generations === 1 ? imageBase64 : latestImageBase64 }] } });
            } else if (url === 'https://api.openai.com/v1/responses') {
                reasoningCalls += 1;
                await route.fulfill({ json: { output_text: reasoningCalls === 2 ? refinedPrompt
                    : JSON.stringify({ score: reasoningCalls === 1 ? 80 : 20, feedback: ['Improve lighting.'] }) } });
            } else if (new URL(url).origin === baseURL) await route.continue();
            else await route.abort();
        });
        await page.goto('/');
        const navigation = page.getByRole('navigation', { name: 'Main navigation' });
        await navigation.getByRole('button', { name: 'Settings', exact: true }).click();
        await page.getByLabel('OpenAI API Key', { exact: true }).fill('synthetic-provider-key');
        await page.locator('section').filter({ has: page.getByRole('heading', { name: 'OpenAI API Key', exact: true }) })
            .getByRole('button', { name: 'Save key', exact: true }).click();
        await navigation.getByRole('button', { name: 'Generate', exact: true }).click();
        await page.evaluate(async (failureIndex) => {
            const modulePath = '/src/lineage/LineageStore.ts';
            const { lineageStore } = await import(modulePath);
            const save = lineageStore.save.bind(lineageStore);
            let iteration = 0;
            lineageStore.save = async (input: { stepType: string }) => {
                if (input.stepType === 'autopilot-iteration' && ++iteration === failureIndex) {
                    lineageStore.save = save;
                    throw new Error('Synthetic lineage storage failure');
                }
                return save(input);
            };
        }, failedIteration);
        await page.getByRole('button', { name: 'Autopilot', exact: true }).click();
        await page.getByLabel('Starting prompt', { exact: true }).fill(prompt);
        await page.getByLabel('Goal', { exact: true }).fill('Keep four colored squares');
        await page.getByRole('button', { name: 'Run Autopilot', exact: true }).click();
        await page.getByRole('button', { name: 'Confirm Run', exact: true }).click();
        await expect(page.getByRole('alert')).toContainText('Synthetic lineage storage failure');
        await page.getByRole('dialog', { name: 'Generate error' }).getByRole('button', { name: 'Close' }).click();
        const expectedWidth = failedIteration === 1 ? 128 : 64;
        const expectedPrompt = failedIteration === 1 ? prompt : refinedPrompt;
        await expect(page.getByRole('img', { name: 'Generated result', exact: true })).toHaveJSProperty('naturalWidth', expectedWidth);
        await expect(page.getByLabel('Starting prompt', { exact: true })).toHaveValue(expectedPrompt);
        expect(generations).toBe(failedIteration);
        expect(reasoningCalls).toBe(failedIteration * 2 - 1);
        const downloadPromise = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Download', exact: true }).click();
        const download = await downloadPromise;
        await download.saveAs(testInfo.outputPath('retained-paid-image.png'));
        expect(await download.failure()).toBeNull();
        const readLineageSource = () => page.evaluate(async () => {
            const modulePath = '/src/generate-session/GenerateSession.ts';
            const { generateSessionStore } = await import(modulePath);
            return generateSessionStore.loadLineageSource();
        });
        const retainedSource = await readLineageSource();
        if (failedIteration === 2) expect(retainedSource?.stepId).toBeTruthy();
        await page.getByRole('button', { name: 'Use as reference', exact: true }).click();
        expect(await readLineageSource()).toEqual(retainedSource);
        await page.getByRole('button', { name: 'Save to Archive', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Saved to Archive', exact: true })).toBeDisabled();
        await page.reload();
        await expect(page.getByRole('img', { name: 'Generated result', exact: true })).toHaveJSProperty('naturalWidth', expectedWidth);
        await navigation.getByRole('button', { name: 'Archive', exact: true }).click();
        await page.getByRole('button', { name: `Open image: ${expectedPrompt}`, exact: true }).click();
        const details = page.getByRole('dialog', { name: 'Image details' });
        await expect(details.locator('.modal-image')).toHaveJSProperty('naturalWidth', expectedWidth);
        await expect(details.locator('.prompt-container p')).toHaveText(expectedPrompt);
        await expect(details.locator('.lineage-entry')).toHaveCount(failedIteration);
        if (failedIteration === 2) {
            await expect(details.locator('.lineage-entry').filter({ hasText: 'Iteration 1 · Score 80' })).toBeVisible();
        }
        await details.screenshot({ path: testInfo.outputPath('saved-paid-candidate.png') });
    });
}

test('Autopilot preserves non-default controls and the next manual batch', async ({ page, context, baseURL }, testInfo) => {
    const requests: Record<string, unknown>[] = [];
    const originalPrompt = 'Autopilot control snapshot';
    const refinedPrompt = 'Four colored squares with cleaner edges';
    await context.route('**/*', async (route) => {
        const request = route.request();
        if (request.url() === 'https://api.openai.com/v1/images/generations') {
            const body = request.postDataJSON();
            requests.push(body);
            await route.fulfill({ json: { data: Array.from({ length: body.n }, () => ({ b64_json: imageBase64 })) } });
        } else if (request.url() === 'https://api.openai.com/v1/responses') {
            const evaluation = request.postData()?.includes('satisfaction-evaluator.v2');
            const outputText = evaluation
                ? JSON.stringify({ score: 80, feedback: ['Sharpen the square edges.'] })
                : refinedPrompt;
            await route.fulfill({ json: { output_text: outputText } });
        } else if (new URL(request.url()).origin === baseURL) await route.continue();
        else await route.abort();
    });
    await page.goto('/');
    const navigation = page.getByRole('navigation', { name: 'Main navigation' });
    await navigation.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByLabel('OpenAI API Key', { exact: true }).fill('synthetic-provider-key');
    await page.locator('section').filter({ has: page.getByRole('heading', { name: 'OpenAI API Key', exact: true }) })
        .getByRole('button', { name: 'Save key', exact: true }).click();
    await navigation.getByRole('button', { name: 'Generate', exact: true }).click();
    await page.getByLabel('Prompt', { exact: true }).fill(originalPrompt);
    await page.getByLabel('QUALITY', { exact: true }).selectOption('high');
    await page.getByLabel('SIZE', { exact: true }).selectOption('1536x1024');
    await page.getByLabel('BACKGROUND', { exact: true }).selectOption('transparent');
    await page.getByLabel('BATCH SIZE', { exact: true }).selectOption('3');
    await page.getByRole('button', { name: 'Autopilot', exact: true }).click();
    await page.getByLabel('Goal', { exact: true }).fill('Four colored squares');
    await page.getByRole('button', { name: 'Run Autopilot', exact: true }).click();
    await page.getByRole('button', { name: 'Confirm Run', exact: true }).click();
    await expect(page.getByText('Best Autopilot Result: iteration 1', { exact: true })).toBeVisible();
    const autopilotControls = { n: 1, quality: 'high', size: '1536x1024', background: 'transparent' };
    expect(requests).toMatchObject([
        { ...autopilotControls, prompt: originalPrompt },
        { ...autopilotControls, prompt: refinedPrompt },
    ]);
    await page.getByRole('button', { name: 'Save to Archive', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Saved to Archive', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Single Shot', exact: true }).click();
    await expect(page.getByLabel('BATCH SIZE', { exact: true })).toHaveValue('3');
    await page.reload();
    await expect(page.getByLabel('BATCH SIZE', { exact: true })).toHaveValue('3');
    await expect(page.getByLabel('QUALITY', { exact: true })).toHaveValue('high');
    await expect(page.getByLabel('SIZE', { exact: true })).toHaveValue('1536x1024');
    await expect(page.getByLabel('BACKGROUND', { exact: true })).toHaveValue('transparent');
    await page.getByLabel('Prompt', { exact: true }).fill('Manual control snapshot');
    await page.getByRole('button', { name: 'Generate 3 images', exact: true }).click();
    await expect(page.getByRole('img', { name: /^Generated result/ })).toHaveCount(3);
    expect(requests).toHaveLength(3);
    expect(requests[2]).toMatchObject({ ...autopilotControls, n: 3 });
    await page.getByLabel('Prompt', { exact: true }).fill('Later draft');
    await page.getByLabel('QUALITY', { exact: true }).selectOption('low');
    await page.getByLabel('SIZE', { exact: true }).selectOption('1024x1536');
    await page.getByLabel('BACKGROUND', { exact: true }).selectOption('opaque');
    await page.getByLabel('BATCH SIZE', { exact: true }).selectOption('2');
    await page.getByRole('button', { name: 'Save all', exact: true }).click();
    await expect(page.getByRole('button', { name: 'All saved', exact: true })).toBeDisabled();
    await page.reload();
    await expect(page.getByLabel('BATCH SIZE', { exact: true })).toHaveValue('2');
    await navigation.getByRole('button', { name: 'Archive', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Open image: Manual control snapshot', exact: true })).toHaveCount(3);
    await page.getByRole('button', { name: 'Open image: Manual control snapshot', exact: true }).first().click();
    const details = page.getByRole('dialog', { name: 'Image details' });
    await expect(details.locator('.prompt-container p')).toHaveText('Manual control snapshot');
    const saved = await page.evaluate(async () => {
        const archivePath = '/src/archive/ArchiveStore.ts';
        const lineagePath = '/src/lineage/LineageStore.ts';
        const { archiveStore } = await import(archivePath);
        const { lineageStore } = await import(lineagePath);
        const sessionPath = '/src/generate-session/GenerateSession.ts';
        const { generateSessionStore } = await import(sessionPath);
        const images = (await archiveStore.list()).filter((image: { prompt: string }) => image.prompt === 'Manual control snapshot');
        return {
            batch: await generateSessionStore.loadCurrentBatch(),
            images: await Promise.all(images.map(async (image: { id: string }) => ({ image, steps: await lineageStore.getByArchiveImageId(image.id) }))),
        };
    });
    expect(saved.batch?.draft?.gptImage).toEqual({ quality: 'high', size: '1536x1024', background: 'transparent', batchSize: 3 });
    expect(saved.images).toHaveLength(3);
    for (const entry of saved.images) {
        expect(entry.image).toMatchObject({ quality: 'high', aspectRatio: '1536x1024', background: 'transparent' });
        expect(entry.steps.at(-1)?.metadata.imageModel.controls).toMatchObject({ quality: 'high', size: '1536x1024', background: 'transparent' });
    }
    await testInfo.attach('control-snapshots', { body: JSON.stringify({ requests, saved }, null, 2), contentType: 'application/json' });
    await details.screenshot({ path: testInfo.outputPath('saved-manual-controls.png') });
});
