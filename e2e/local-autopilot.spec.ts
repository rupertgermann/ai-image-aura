import { readFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

const imageOrigin = 'http://127.0.0.1:6123';
const reasoningOrigin = 'http://127.0.0.1:6143';
const imageEndpoint = `${imageOrigin}/v1/images/generations`;
const reasoningEndpoint = `${reasoningOrigin}/v1/chat/completions`;
const firstImage = readFileSync(new URL('./fixtures/four-colors.png', import.meta.url)).toString('base64');
const goal = 'Four colored squares with a readable title';
const startingPrompt = 'Four colored squares; the exact title reads "FOUR".';
const refinedPrompt = 'Four colored squares; the exact title "FOUR" uses large navy letters.';
const firstFeedback = 'Make the title easier to read.';
const visionModel = 'vision-model:latest';
const textModel = 'text-only:latest';

const discoveryCases = [
    {
        name: 'Ollama',
        catalog: {
            '/api/tags': { models: [
                { name: visionModel, capabilities: ['completion', 'vision'] },
                { name: 'older-vision:latest' },
                { name: textModel, capabilities: ['completion'] },
                { name: 'remote:latest', remote_host: 'https://ollama.com', capabilities: ['vision'] },
            ] },
            '/api/show': { capabilities: ['completion', 'vision'] },
        },
        modelIds: [visionModel, 'older-vision:latest'],
        select: visionModel,
    },
    {
        name: 'LM Studio',
        catalog: {
            '/api/v1/models': { models: [
                { type: 'llm', key: 'publisher/vision', capabilities: { vision: true }, loaded_instances: [{ id: 'loaded-vision' }] },
                { type: 'llm', key: 'publisher/unloaded-vision', capabilities: { vision: true }, loaded_instances: [] },
                { type: 'llm', key: textModel, capabilities: { vision: false } },
                { type: 'embedding', key: 'embedding-model' },
            ] },
        },
        modelIds: ['loaded-vision', 'publisher/unloaded-vision'],
        select: 'loaded-vision',
    },
    {
        name: 'a compatibility endpoint without vision metadata',
        catalog: { '/v1/models': { data: [{ id: 'custom-model' }] } },
        modelIds: ['custom-model'],
        select: 'custom-model',
    },
];

for (const discovery of discoveryCases) {
    test(`lists local reasoning models from ${discovery.name}`, async ({ page, context, baseURL }) => {
        const catalog: Record<string, unknown> = discovery.catalog;
        const appOrigin = new URL(baseURL ?? '').origin;
        const metadataRequests: { path: string; method: string; authorization: string | null }[] = [];
        await context.route('**/*', async (route) => {
            const request = route.request();
            const { origin, pathname } = new URL(request.url());
            if (origin === appOrigin) return route.continue();
            if (origin !== reasoningOrigin) return route.abort();
            const headers = {
                'access-control-allow-origin': appOrigin,
                'access-control-allow-methods': 'GET, POST',
                'access-control-allow-headers': 'content-type',
            };
            if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
            metadataRequests.push({ path: pathname, method: request.method(), authorization: await request.headerValue('authorization') });
            if (!(pathname in catalog)) return route.fulfill({ status: 404, headers });
            if (pathname === '/api/show') expect(request.postDataJSON()).toEqual({ model: 'older-vision:latest' });
            return route.fulfill({ headers, json: catalog[pathname] });
        });

        await page.goto('/');
        await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Settings', exact: true }).click();
        const section = page.getByRole('region', { name: 'Local reasoning (Ollama or LM Studio)' });
        const endpoint = section.getByLabel('Reasoning server URL', { exact: true });
        await endpoint.fill(`${reasoningOrigin}/v1`);
        await section.getByRole('button', { name: 'Test connection', exact: true }).click();
        const picker = section.getByRole('combobox', { name: 'Local model ID' });
        await expect(picker).toBeVisible();
        for (const id of discovery.modelIds) await expect(picker.getByRole('option', { name: id, exact: true })).toHaveCount(1);
        for (const id of [textModel, 'embedding-model', 'remote:latest']) await expect(picker.getByRole('option', { name: id, exact: true })).toHaveCount(0);
        if (discovery.select === 'custom-model') await expect(section.getByRole('status')).toContainText(/vision support could not be verified/i);

        await picker.selectOption(discovery.select);
        await section.getByRole('button', { name: 'Save local reasoning', exact: true }).click();
        await page.reload();
        await expect(endpoint).toHaveValue(reasoningOrigin);
        await expect(section.getByLabel('Local model ID', { exact: true })).toHaveValue(discovery.select);
        expect(metadataRequests.every(({ path, method, authorization }) => authorization === null
            && (method === 'GET' || (method === 'POST' && path === '/api/show')))).toBe(true);
    });
}

type EndpointFailure = 'unavailable' | 'text-only' | 'invalid-evaluation' | 'token-limit';

async function mockLocalEndpoints({ context, baseURL, failure }: {
    context: BrowserContext;
    baseURL: string | undefined;
    failure?: EndpointFailure;
}) {
    const appOrigin = new URL(baseURL ?? '').origin;
    const requests: { url: string; body: unknown; authorization: string | null }[] = [];
    const unexpectedExternal: string[] = [];
    const completions = [
        startingPrompt,
        JSON.stringify({ score: 65, feedback: [firstFeedback] }),
        refinedPrompt,
        JSON.stringify({ score: 98, feedback: ['The title is clearly legible.'] }),
    ];
    const headers = {
        'access-control-allow-origin': appOrigin,
        'access-control-allow-methods': 'GET, POST',
        'access-control-allow-headers': 'content-type, authorization',
    };

    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = request.url();
        if (new URL(url).origin === appOrigin) return route.continue();
        if (request.method() === 'GET' && url === `${imageOrigin}/v1/models`) {
            return route.fulfill({ headers, json: { data: [{ id: 'flux-2-klein-4b' }] } });
        }
        if (request.method() === 'GET' && url === `${imageOrigin}/aura/v1/capabilities`) {
            return route.fulfill({ headers, json: { models: [] } });
        }
        if (url !== imageEndpoint && url !== reasoningEndpoint) {
            const isOptionalFont = request.resourceType() === 'stylesheet' && request.method() === 'GET'
                && new URL(url).origin === 'https://fonts.googleapis.com';
            if (!isOptionalFont) unexpectedExternal.push(url);
            return route.abort();
        }
        if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
        requests.push({ url, body: request.postDataJSON(), authorization: await request.headerValue('authorization') });
        if (url === imageEndpoint) {
            return route.fulfill({ headers, json: { data: [{ b64_json: firstImage }] } });
        }
        if (failure === 'unavailable') return route.abort('connectionrefused');
        if (failure === 'text-only') {
            return route.fulfill({ status: 400, headers, json: { error: { message: 'This model does not support images.' } } });
        }
        if (failure === 'invalid-evaluation') {
            return route.fulfill({ headers, json: { choices: [{ message: { content: 'I cannot evaluate this image.' } }] } });
        }
        if (failure === 'token-limit') {
            return route.fulfill({ headers, json: { choices: [{ finish_reason: 'length', message: { content: '' } }] } });
        }
        return route.fulfill({ headers, json: { choices: [{ message: { content: completions.shift() } }] } });
    });

    return { requests, unexpectedExternal };
}

async function configureLocalAutopilot(page: Page, model: string) {
    await page.goto('/');
    const navigation = page.getByRole('navigation', { name: 'Main navigation' });
    await navigation.getByRole('button', { name: 'Settings', exact: true }).click();
    const imageSettings = page.locator('section').filter({
        has: page.getByRole('heading', { name: 'Local server (stable-diffusion.cpp)', exact: true }),
    });
    await imageSettings.getByLabel('Server URL', { exact: true }).fill(imageOrigin);
    await imageSettings.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByLabel('Reasoning server URL', { exact: true }).fill(reasoningOrigin);
    await page.getByLabel('Local model ID', { exact: true }).fill(model);
    await page.getByRole('button', { name: 'Save local reasoning', exact: true }).click();
    await page.reload();
    await expect(page.getByLabel('OpenAI API Key', { exact: true })).toHaveValue('');
    await expect(page.getByLabel('Google (Gemini) API Key', { exact: true })).toHaveValue('');
    await expect(imageSettings.getByLabel('Server URL', { exact: true })).toHaveValue(imageOrigin);
    await expect(page.getByLabel('Reasoning server URL', { exact: true })).toHaveValue(reasoningOrigin);
    await expect(page.getByLabel('Local model ID', { exact: true })).toHaveValue(model);
    await navigation.getByRole('button', { name: 'Generate', exact: true }).click();
    await page.getByLabel('Image model', { exact: true }).selectOption({ label: 'FLUX.2 klein 4B' });
    await page.getByRole('button', { name: 'Autopilot', exact: true }).click();
    await page.getByLabel('Reasoning model', { exact: true }).selectOption({ label: 'Local vision model' });
    await page.getByLabel('Goal', { exact: true }).fill(goal);
}

async function runAutopilot(page: Page) {
    await page.getByRole('button', { name: 'Run Autopilot', exact: true }).click();
    await page.getByRole('button', { name: 'Confirm Run', exact: true }).click();
}

test('Autopilot optimizes, evaluates with vision, and refines through local endpoints without hosted keys', async ({ page, context, baseURL }, testInfo) => {
    const { requests, unexpectedExternal } = await mockLocalEndpoints({ context, baseURL });
    await configureLocalAutopilot(page, visionModel);
    await expect(page.getByText('No API charges for this run.').first()).toBeVisible();
    await page.getByRole('button', { name: 'Create starting prompt', exact: true }).click();
    const prompt = page.getByLabel('Starting prompt', { exact: true });
    await expect(prompt).toHaveValue(startingPrompt);
    await page.getByRole('button', { name: 'Recommended: 4' }).click();
    await runAutopilot(page);

    await expect(page.getByText('Best Autopilot Result: iteration 2', { exact: true })).toBeVisible();
    await expect(page.getByRole('img', { name: 'Generated result', exact: true })).toBeVisible();
    await expect(prompt).toHaveValue(refinedPrompt);
    await page.getByText(/^Generation details/).click();
    await expect(page.locator('.cost-total-row').filter({ hasText: /^Total/ }).getByText('$0.00', { exact: true })).toBeVisible();
    for (const label of ['Goal translation', 'Satisfaction evaluation', 'Prompt refinement']) {
        await expect(page.locator('.cost-line-item').filter({ hasText: label }).first().getByText('$0.00', { exact: true })).toBeVisible();
    }

    expect(unexpectedExternal).toEqual([]);
    expect(requests.map(({ url }) => url)).toEqual([
        reasoningEndpoint, imageEndpoint, reasoningEndpoint, reasoningEndpoint, imageEndpoint, reasoningEndpoint,
    ]);
    expect(requests.map(({ authorization }) => authorization)).toEqual(Array(6).fill(null));
    expect(requests.filter(({ url }) => url === reasoningEndpoint).map(({ body }) => body)).toMatchObject(
        Array.from({ length: 4 }, () => ({ model: visionModel })),
    );
    expect(JSON.stringify(requests[0].body)).toContain(goal);
    const sampling = ' <sd_cpp_extra_args>{"sample_params":{"sample_steps":4}}</sd_cpp_extra_args>';
    expect(requests[1].body).toMatchObject({ model: 'flux-2-klein-4b', prompt: startingPrompt + sampling, n: 1 });
    for (const index of [2, 5]) {
        expect(requests[index].body).toMatchObject({
            messages: expect.arrayContaining([expect.objectContaining({
                role: 'user', content: expect.arrayContaining([
                    { type: 'image_url', image_url: { url: `data:image/png;base64,${firstImage}` } },
                ]),
            })]),
            response_format: {
                type: 'json_schema',
                json_schema: { schema: { required: ['score', 'feedback'] } },
            },
        });
    }
    expect(JSON.stringify(requests[3].body)).toContain(firstFeedback);
    expect(requests[4].body).toMatchObject({ model: 'flux-2-klein-4b', prompt: refinedPrompt + sampling, n: 1 });
    await testInfo.attach('local-endpoint-requests', { body: JSON.stringify({ requests, unexpectedExternal }, null, 2), contentType: 'application/json' });
    await page.screenshot({ path: testInfo.outputPath('local-autopilot-result.png'), fullPage: true });
});

for (const failure of ['unavailable', 'text-only', 'invalid-evaluation', 'token-limit'] satisfies EndpointFailure[]) {
    test(`local Autopilot reports ${failure} reasoning without a hosted fallback`, async ({ page, context, baseURL }) => {
        const { requests, unexpectedExternal } = await mockLocalEndpoints({ context, baseURL, failure });
        await configureLocalAutopilot(page, failure === 'text-only' ? textModel : visionModel);
        await page.getByLabel('Starting prompt', { exact: true }).fill(startingPrompt);
        await runAutopilot(page);

        const error = page.getByRole('dialog', { name: 'Generate error' }).getByRole('alert');
        if (failure === 'unavailable') {
            await expect(error).toContainText(/could not reach|unreachable/i);
            await expect(error).toContainText(reasoningOrigin);
        } else if (failure === 'token-limit') {
            await expect(error).toContainText('Increase the context length in your local reasoning server');
        } else {
            await expect(error).toContainText(/vision-capable|does not support images/i);
        }
        expect(unexpectedExternal).toEqual([]);
        expect(requests.map(({ url, authorization }) => ({ url, authorization }))).toEqual([
            { url: imageEndpoint, authorization: null }, { url: reasoningEndpoint, authorization: null },
        ]);
    });
}
