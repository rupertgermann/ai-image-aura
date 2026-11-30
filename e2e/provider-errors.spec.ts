import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const imageBase64 = readFileSync(new URL('./fixtures/four-colors.png', import.meta.url)).toString('base64');
const prompt = 'Four colored squares for provider error recovery';

async function configureKey(page: Page, provider: 'OpenAI' | 'Google') {
    const navigation = page.getByRole('navigation', { name: 'Main navigation' });
    await navigation.getByRole('button', { name: 'Settings', exact: true }).click();
    const title = provider === 'Google' ? 'Google (Gemini) API Key' : 'OpenAI API Key';
    await page.getByLabel(title, { exact: true }).fill('synthetic-provider-key');
    await page.locator('section').filter({ has: page.getByRole('heading', { name: title }) })
        .getByRole('button', { name: 'Save key' }).click();
    await navigation.getByRole('button', { name: 'Generate', exact: true }).click();
}

test.beforeEach(async ({ context, baseURL, page }) => {
    await context.route('**/*', (route) => new URL(route.request().url()).origin === baseURL
        ? route.continue()
        : route.abort());
    await page.goto('/');
    await configureKey(page, 'OpenAI');
    await page.getByLabel('Prompt', { exact: true }).fill(prompt);
});

test('single-image runs show partial previews and replace them with completed results', async ({ page }, testInfo) => {
    await page.evaluate((base64) => {
        const originalFetch = window.fetch.bind(window);
        window.fetch = async (input, init) => {
            if (String(input) !== 'https://api.openai.com/v1/images/generations') return originalFetch(input, init);
            const request = JSON.parse(String(init?.body));
            if (request.n !== 1 || request.stream !== true) throw new Error('Expected one streaming image');
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 32;
            const partial = canvas.toDataURL().split(',')[1];
            return new Response(new ReadableStream({
                start(controller) {
                    const emit = (type: string, image: string) => controller.enqueue(new TextEncoder().encode(
                        `event: ${type}\ndata: ${JSON.stringify({ type, b64_json: image })}\n\n`,
                    ));
                    emit('image_generation.partial_image', partial);
                    window.addEventListener('complete-generation', () => {
                        emit('image_generation.completed', base64);
                        controller.close();
                    }, { once: true });
                },
            }), { headers: { 'content-type': 'text/event-stream' } });
        };
    }, imageBase64);
    const preview = page.getByRole('img', { name: 'In-progress generation preview', exact: true });
    const result = page.getByRole('img', { name: 'Generated result', exact: true });
    for (const run of [1, 2]) {
        await page.getByLabel('Prompt', { exact: true }).fill(`Streaming run ${run}`);
        await page.getByRole('button', { name: 'Generate image', exact: true }).click();
        if (run === 2) await page.getByRole('button', { name: 'Continue', exact: true }).click();
        await expect(preview).toHaveJSProperty('naturalWidth', 32);
        await page.screenshot({ path: testInfo.outputPath(`run-${run}-partial.png`) });
        await page.evaluate(() => window.dispatchEvent(new Event('complete-generation')));
        await expect(preview).toHaveCount(0);
        await expect(result).toHaveJSProperty('naturalWidth', 128);
        await expect(page.getByRole('button', { name: 'Save to Archive', exact: true })).toBeEnabled();
    }
    await page.getByRole('button', { name: 'Save to Archive', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Saved to Archive', exact: true })).toBeDisabled();
    await page.reload();
    await expect(preview).toHaveCount(0);
    await expect(result).toHaveJSProperty('naturalWidth', 128);
    await page.screenshot({ path: testInfo.outputPath('completed-stream-reloaded.png') });
});

test('a completed streaming image survives a trailing reset and remains downloadable and saveable', async ({ page }, testInfo) => {
    await page.evaluate((base64) => {
        const originalFetch = window.fetch.bind(window);
        window.fetch = async (input, init) => {
            if (String(input) !== 'https://api.openai.com/v1/images/generations') return originalFetch(input, init);
            let completed = false;
            return new Response(new ReadableStream({
                pull(controller) {
                    if (completed) {
                        controller.error(new Error('Synthetic reset after final image'));
                        return;
                    }
                    completed = true;
                    controller.enqueue(new TextEncoder().encode(`event: image_generation.completed\ndata: ${JSON.stringify({ type: 'image_generation.completed', b64_json: base64 })}\n\n`));
                },
            }), { headers: { 'content-type': 'text/event-stream' } });
        };
    }, imageBase64);
    await page.getByRole('button', { name: 'Generate image', exact: true }).click();
    await expect(page.getByRole('img', { name: 'Generated result', exact: true })).toHaveJSProperty('naturalWidth', 128);
    await expect(page.getByRole('alert')).toHaveCount(0);
    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download', exact: true }).click();
    const download = await downloaded;
    await download.saveAs(testInfo.outputPath('completed-stream-image.png'));
    expect(await download.failure()).toBeNull();
    await page.getByRole('button', { name: 'Save to Archive', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Saved to Archive', exact: true })).toBeDisabled();
    await page.reload();
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Archive', exact: true }).click();
    await page.getByRole('button', { name: `Open image: ${prompt}`, exact: true }).click();
    const details = page.getByRole('dialog', { name: 'Image details' });
    await expect(details.locator('.modal-image')).toHaveJSProperty('naturalWidth', 128);
    await details.screenshot({ path: testInfo.outputPath('completed-stream-archive.png') });
});

const reportedPrompt = 'film still from a Alice Rohrwacher movie set in 2015, directed by Fantasy, featuring An starship in a city, captured in the iconic style of Atsushi Okui. The image evokes a sense of Low-key lighting and nostalgia. The composition is a Wide shot, with intense lighting, rendered in the rich, nostalgic tones of Kodachrome film. The scene includes atmospheric, featuring detailed textures, dramatic contrasts, and a cinematic atmosphere, creating a visually striking and memorable artwork.';

for (const { model, response, expectedMessage } of [
    {
        model: 'gpt-image-2.6-flare',
        response: `event: error\ndata: ${JSON.stringify({
            type: 'error',
            code: 'moderation_blocked',
            message: 'Your request was rejected by the moderation system.',
            moderation_details: { moderation_stage: 'input' },
        })}\n\n`,
        expectedMessage: 'OpenAI’s safety checks blocked the prompt or reference images. Your request was rejected by the moderation system.',
    },
    {
        model: 'gpt-image-2.6-sunburst',
        response: `data: ${JSON.stringify({ error: {
            type: 'image_generation_user_error',
            code: 'moderation_blocked',
            moderation_details: { moderation_stage: 'output' },
        } })}\n\n`,
        expectedMessage: 'OpenAI’s safety checks blocked the generated image.',
    },
]) {
    test(`${model} shows its streamed moderation failure in the generation dialog`, async ({ page }, testInfo) => {
        await page.route('https://api.openai.com/v1/images/generations', async (route) => {
            expect(route.request().postDataJSON()).toMatchObject({ model, stream: true });
            await route.fulfill({ contentType: 'text/event-stream', body: response });
        });
        await page.getByLabel('Image model', { exact: true }).selectOption(model);
        await page.getByLabel('Prompt', { exact: true }).fill(reportedPrompt);
        await page.getByRole('button', { name: 'Generate image', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'Generate error' });
        await expect(dialog.getByRole('alert')).toHaveText(expectedMessage);
        await dialog.screenshot({ path: testInfo.outputPath('openai-moderation.png'), animations: 'disabled' });
    });
}

test('the generation dialog shows HTTP error details and distinguishes an unexplained empty response', async ({ page }, testInfo) => {
    const cases = [
        { status: 429, json: { error: { message: 'Your project has reached its spend limit.' } }, expected: 'Your project has reached its spend limit.' },
        { status: 503, json: { error: { code: 'server_is_overloaded' } }, expected: 'OpenAI reported an image generation error (server_is_overloaded).' },
        { status: 200, json: { data: [] }, expected: 'OpenAI did not return an image or provide a reason.' },
    ];
    const dialog = page.getByRole('dialog', { name: 'Generate error' });
    for (const { status, json, expected } of cases) {
        await page.route('https://api.openai.com/v1/images/generations', (route) => route.fulfill({ status, json }), { times: 1 });
        await page.getByRole('button', { name: 'Generate image', exact: true }).click();
        await expect(dialog.getByRole('alert')).toHaveText(expected);
        await dialog.screenshot({ path: testInfo.outputPath(`openai-response-${status}.png`), animations: 'disabled' });
        await dialog.getByRole('button', { name: 'Close' }).click();
    }
});

test('a failed generation preserves completed batch results and can be retried', async ({ page }, testInfo) => {
    let requests = 0;
    await page.route('https://api.openai.com/v1/images/generations', async (route) => {
        requests += 1;
        if (requests === 2) {
            await route.fulfill({ status: 502, contentType: 'text/plain', body: 'upstream unavailable' });
        } else {
            const count = route.request().postDataJSON().n;
            await route.fulfill({ json: { data: Array.from({ length: count }, () => ({ b64_json: imageBase64 })) } });
        }
    });
    await page.getByLabel('BATCH SIZE', { exact: true }).selectOption('2');
    await page.getByRole('button', { name: 'Generate 2 images', exact: true }).click();
    await expect(page.getByRole('img', { name: /^Generated result/ })).toHaveCount(2);
    await page.getByRole('button', { name: 'Generate 2 images', exact: true }).click();
    await page.getByRole('dialog', { name: 'Replace unsaved results?' }).getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('generation-failure.png'), fullPage: true });
    await expect(page.getByRole('alert')).toHaveText('OpenAI API Error: 502');
    await page.getByRole('dialog', { name: 'Generate error' }).getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('img', { name: /^Generated result/ })).toHaveCount(2);
    await expect(page.getByRole('button', { name: 'Save all', exact: true })).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath('generation-error-retained-batch.png'), fullPage: true });
    await page.reload();
    await expect(page.getByRole('img', { name: /^Generated result/ })).toHaveCount(2);
    await expect(page.getByRole('button', { name: 'Save all', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Generate 2 images', exact: true }).click();
    await page.getByRole('dialog', { name: 'Replace unsaved results?' }).getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Generate 2 images', exact: true })).toBeEnabled();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('img', { name: /^Generated result/ })).toHaveCount(2);
    await expect(page.getByRole('img', { name: 'Generated result 1', exact: true })).toHaveJSProperty('naturalWidth', 128);
    expect(requests).toBe(3);
    await page.screenshot({ path: testInfo.outputPath('generation-retry.png'), fullPage: true });
});

test('a first failed batch shows slot errors and a partial retry keeps its successful result', async ({ page }, testInfo) => {
    let requests = 0;
    await page.route('https://api.openai.com/v1/images/generations', async (route) => {
        requests += 1;
        await route.fulfill({ json: { data: requests === 1
            ? [{ error: { message: 'First result unavailable' } }, { error: 'Second result unavailable' }]
            : [{ b64_json: imageBase64 }, { error: 'Second result unavailable' }] } });
    });
    await page.getByLabel('BATCH SIZE', { exact: true }).selectOption('2');
    await page.getByRole('button', { name: 'Generate 2 images', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Generate error' });
    await expect(dialog.getByRole('alert')).toHaveText('First result unavailable Second result unavailable');
    const resultSlots = page.locator('.result-slot-card');
    await expect(resultSlots.getByText('First result unavailable', { exact: true })).toBeVisible();
    await expect(resultSlots.getByText('Second result unavailable', { exact: true })).toBeVisible();
    await expect(page.getByRole('img', { name: /^Generated result/ })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('first-batch-failure.png'), fullPage: true });
    await page.getByRole('dialog', { name: 'Generate error' }).getByRole('button', { name: 'Close' }).click();
    await page.getByRole('button', { name: 'Generate 2 images', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('img', { name: 'Generated result 1', exact: true })).toHaveJSProperty('naturalWidth', 128);
    await expect(page.getByText('Second result unavailable', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save all', exact: true })).toBeEnabled();
    expect(requests).toBe(2);
    await page.screenshot({ path: testInfo.outputPath('partial-batch-retry.png'), fullPage: true });
});

test('a failed AI transform preserves the Editor draft and allows retry', async ({ page }, testInfo) => {
    await page.route('https://api.openai.com/v1/images/generations', (route) => route.fulfill({
        json: { data: [{ b64_json: imageBase64 }] },
    }));
    let edits = 0;
    await page.route('https://api.openai.com/v1/images/edits', async (route) => {
        edits += 1;
        await route.fulfill(edits === 1
            ? { status: 502, contentType: 'text/plain', body: 'upstream unavailable' }
            : { json: { data: [{ b64_json: imageBase64 }] } });
    });
    await page.getByRole('button', { name: 'Generate image', exact: true }).click();
    await page.getByRole('button', { name: 'Save to Archive', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Saved to Archive', exact: true })).toBeDisabled();
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Archive', exact: true }).click();
    await page.getByRole('button', { name: `Open image: ${prompt}`, exact: true }).click();
    await page.getByRole('dialog', { name: 'Image details' }).getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('slider', { name: 'Brightness', exact: true }).press('End');
    const brightness = await page.getByRole('slider', { name: 'Brightness', exact: true }).inputValue();
    expect(brightness).not.toBe('100');
    await page.locator('.ai-edit-section summary').click();
    await page.getByRole('textbox', { name: 'AI transformation prompt' }).fill('Keep the colored squares');
    await page.getByRole('button', { name: 'Transform with AI', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveText('OpenAI API Error: 502');
    await expect(page.getByRole('slider', { name: 'Brightness', exact: true })).toHaveValue(brightness);
    await expect(page.getByRole('textbox', { name: 'AI transformation prompt' })).toHaveValue('Keep the colored squares');
    await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeEnabled();
    await expect(page.locator('.layer-name')).toHaveCount(1);
    await page.screenshot({ path: testInfo.outputPath('editor-error-retained-draft.png'), fullPage: true });
    await page.getByRole('button', { name: 'Transform with AI', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.locator('.layer-name')).toHaveCount(2);
    await expect(page.getByRole('textbox', { name: 'AI transformation prompt' })).toHaveValue('');
    expect(edits).toBe(2);
    await page.screenshot({ path: testInfo.outputPath('editor-retry.png'), fullPage: true });
});

test('malformed Gemini reasoning shows a deliberate error and can be retried', async ({ page }, testInfo) => {
    await configureKey(page, 'Google');
    let requests = 0;
    await page.route('https://generativelanguage.googleapis.com/**', async (route) => {
        requests += 1;
        await route.fulfill({ json: requests === 1
            ? { candidates: [null] }
            : { candidates: [{ content: { parts: [{ text: 'Four colored squares on paper' }] } }] } });
    });
    await page.getByRole('button', { name: 'Autopilot', exact: true }).click();
    await page.getByLabel('Reasoning model', { exact: true }).selectOption('gemini-2.5-flash');
    await page.getByLabel('Goal', { exact: true }).fill('Keep the colored squares');
    await page.getByRole('button', { name: 'Create starting prompt', exact: true }).click();
    const errorDialog = page.getByRole('dialog', { name: 'Generate error' });
    await expect(errorDialog.getByRole('alert')).toHaveText('Malformed response from Google Gemini');
    await page.screenshot({ path: testInfo.outputPath('gemini-error.png'), fullPage: true, animations: 'disabled' });
    await errorDialog.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByLabel('Starting prompt', { exact: true })).toHaveValue(prompt);
    await page.getByRole('button', { name: 'Create starting prompt', exact: true }).click();
    await expect(page.getByLabel('Starting prompt', { exact: true })).toHaveValue('Four colored squares on paper');
    await expect(page.getByText('Malformed response from Google Gemini', { exact: true })).toHaveCount(0);
    expect(requests).toBe(2);
    await page.screenshot({ path: testInfo.outputPath('gemini-retry.png'), fullPage: true });
});

test('malformed OpenAI batch entries keep successful results in their original slots', async ({ page }, testInfo) => {
    await page.route('https://api.openai.com/v1/images/generations', (route) => route.fulfill({
        json: { data: [{ b64_json: imageBase64 }, null, { b64_json: imageBase64 }, { b64_json: { invalid: true } }] },
    }));
    await page.getByLabel('BATCH SIZE', { exact: true }).selectOption('4');
    await page.getByRole('button', { name: 'Generate 4 images', exact: true }).click();
    await expect(page.getByRole('img', { name: 'Generated result 1', exact: true })).toHaveJSProperty('naturalWidth', 128);
    await expect(page.getByRole('img', { name: 'Generated result 3', exact: true })).toHaveJSProperty('naturalWidth', 128);
    await expect(page.getByRole('img', { name: /^Generated result/ })).toHaveCount(2);
    await expect(page.getByText('Malformed image result from OpenAI', { exact: true })).toHaveCount(2);
    await page.reload();
    const thirdResult = page.locator('.result-slot-card').filter({ hasText: 'Result 3' });
    await thirdResult.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(thirdResult.getByRole('button', { name: 'Saved', exact: true })).toBeDisabled();
    await expect(page.getByRole('img', { name: 'Generated result 3', exact: true })).toHaveJSProperty('naturalWidth', 128);
    await page.screenshot({ path: testInfo.outputPath('malformed-openai-slots.png'), fullPage: true });
});

test('malformed Google image candidates and parts show deliberate errors and allow retry', async ({ page }, testInfo) => {
    await configureKey(page, 'Google');
    await page.getByLabel('Image model', { exact: true }).selectOption('nano-banana-pro');
    const malformedResponses = [
        { candidates: {} },
        { candidates: [null] },
        { candidates: [{ content: { parts: {} } }] },
        { candidates: [{ content: { parts: [null] } }] },
        { candidates: [{ content: { parts: [{ inlineData: { data: 123 } }] } }] },
    ];
    let requests = 0;
    await page.route('https://generativelanguage.googleapis.com/**', (route) => route.fulfill({
        json: malformedResponses[requests++] ?? { candidates: [{ content: { parts: [{ inlineData: { data: imageBase64 } }] } }] },
    }));
    for (let attempt = 0; attempt < malformedResponses.length; attempt += 1) {
        await page.getByRole('button', { name: 'Generate image', exact: true }).click();
        await expect(page.getByRole('alert')).toHaveText('Malformed response from Google Gemini');
        if (attempt === 0) await page.screenshot({ path: testInfo.outputPath('malformed-google-image.png'), fullPage: true });
        await page.getByRole('dialog', { name: 'Generate error' }).getByRole('button', { name: 'Close' }).click();
        await expect(page.getByRole('button', { name: 'Generate image', exact: true })).toBeEnabled();
        await expect(page.getByRole('img', { name: 'Generated result', exact: true })).toHaveCount(0);
    }
    await page.getByRole('button', { name: 'Generate image', exact: true }).click();
    await expect(page.getByRole('img', { name: 'Generated result', exact: true })).toHaveJSProperty('naturalWidth', 128);
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(requests).toBe(6);
    await page.screenshot({ path: testInfo.outputPath('google-image-retry.png'), fullPage: true });
});
