import { persistentTest } from './fixtures/persistentBrowser';
import { readFile, writeFile } from 'node:fs/promises';
import { expect, test, type BrowserContext, type Page, type Request, type Route, type TestInfo } from '@playwright/test';
import JSZip from 'jszip';
import { parseArchiveManifest, parseLineageManifest } from '../src/archive/ArchiveManifest';
import { parseLocalRunInputAssets } from '../src/lineage/localRunInputs';
import {
    FLUX_2_KLEIN_4B_IMAGE_MODEL,
    FLUX_3_IMAGE_KLEIN_IMAGE_MODEL,
    IDEOGRAM_4_6_DEV_IMAGE_MODEL,
    KREA_2_TURBO_IMAGE_MODEL,
    MINIMAX_H3_IMAGE_MODEL,
    MOSS_IMAGE_SFT_IMAGE_MODEL,
    QWEN_IMAGE_LAYERED_IMAGE_MODEL,
    Z_IMAGE_TURBO_IMAGE_MODEL,
} from '../src/utils/openaiModels';

const imageOrigin = 'http://127.0.0.1:6123';
const visionOrigin = 'http://127.0.0.1:6143';
const visionModel = 'qwen4:latest';
const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST',
    'access-control-allow-headers': 'content-type',
};
const fourColors = (await readFile(new URL('./fixtures/four-colors.png', import.meta.url))).toString('base64');
const nativeRuntime = { runtime: 'sdcpp', runtimeRevision: 'fixture-native-build', weightRevision: 'fixture-native-weights' };
const ideogramNative = { runtime: 'ideogram-native', runtimeRevision: 'fixture-native-adapter', weightRevision: 'fixture-bf16-weights' };
const ideogramFull = {
    runtime: 'ideogram-bf16', runtimeRevision: 'fixture-python-adapter', weightRevision: 'fixture-bf16-weights',
    features: { magicPrompt: true, snapback: true, imageLora: true, advancedSampling: true, editExactSize: true },
    adapters: [{ id: 'ink', label: 'Ink', revision: 'ink-v1', captionDropout: true }],
};
const nativeModels = [
    FLUX_2_KLEIN_4B_IMAGE_MODEL,
    FLUX_3_IMAGE_KLEIN_IMAGE_MODEL,
    KREA_2_TURBO_IMAGE_MODEL,
    MINIMAX_H3_IMAGE_MODEL,
    MOSS_IMAGE_SFT_IMAGE_MODEL,
    QWEN_IMAGE_LAYERED_IMAGE_MODEL,
    Z_IMAGE_TURBO_IMAGE_MODEL,
];

async function routeLocalDiscovery(
    context: BrowserContext,
    baseURL: string | undefined,
    { ideogram = () => ideogramFull, kreaReady = () => true, directMoss = false }: {
        ideogram?: () => typeof ideogramNative | typeof ideogramFull;
        kreaReady?: () => boolean;
        directMoss?: boolean;
    } = {},
) {
    const unexpected: string[] = [];
    await context.route('**/*', (route) => {
        const request = route.request();
        const { origin, pathname } = new URL(request.url());
        if (origin === baseURL) return route.continue();
        if (origin !== imageOrigin && origin !== visionOrigin) {
            if (origin !== 'https://fonts.googleapis.com' || request.resourceType() !== 'stylesheet') unexpected.push(request.url());
            return route.abort();
        }
        if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        if (origin === imageOrigin && pathname === '/v1/models') {
            if (directMoss) return route.fulfill({ headers: cors, json: {
                object: 'list',
                data: [{
                    id: MOSS_IMAGE_SFT_IMAGE_MODEL, object: 'model', owned_by: 'local',
                    meta: { llamaswap: { aura_model: { ...nativeRuntime, ready: true, routing: 'direct' } } },
                }],
            } });
            const models = [
                ...nativeModels.map((id) => ({
                    id, ...nativeRuntime,
                    ...(id === KREA_2_TURBO_IMAGE_MODEL && !kreaReady()
                        ? { ready: false, reason: 'Krea fixture weights are missing.' }
                        : { ready: true }),
                })),
                { id: IDEOGRAM_4_6_DEV_IMAGE_MODEL, ready: true, ...ideogram() },
            ];
            return route.fulfill({ headers: cors, json: { data: models.map(({ id, ...aura_model }) => ({ id, meta: { llamaswap: { aura_model } } })) } });
        }
        if (origin === imageOrigin && pathname === `/upstream/${IDEOGRAM_4_6_DEV_IMAGE_MODEL}/aura/v1/capabilities`) {
            return route.fulfill({ headers: cors, json: { models: [{ id: IDEOGRAM_4_6_DEV_IMAGE_MODEL, ready: true, ...ideogram() }] } });
        }
        if (origin === imageOrigin && pathname === '/aura/v1/capabilities') return route.fulfill({ status: 404, headers: cors });
        unexpected.push(request.url());
        return route.abort();
    });
    return unexpected;
}

function openView(page: Page, name: string) {
    return page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name, exact: true }).click();
}

async function configureImageServer(page: Page, origin = imageOrigin) {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await openView(page, 'Settings');
    const settings = page.locator('section').filter({
        has: page.getByRole('heading', { name: 'Local server (stable-diffusion.cpp)', exact: true }),
    });
    await settings.getByLabel('Server URL', { exact: true }).fill(origin);
    await settings.getByRole('button', { name: 'Save', exact: true }).click();
    return settings;
}

async function makePng(page: Page, { width, height, color, half }: { width: number; height: number; color: string; half?: 'left' | 'right' }) {
    return page.evaluate(({ width, height, color, half }) => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const drawing = canvas.getContext('2d');
        if (!drawing) throw new Error('Canvas unavailable');
        drawing.fillStyle = color;
        drawing.fillRect(half === 'right' ? width / 2 : 0, 0, half ? width / 2 : width, height);
        return canvas.toDataURL('image/png').split(',')[1];
    }, { width, height, color, half });
}

function pngUpload(name: string, base64: string) {
    return { name: `${name}.png`, mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') };
}

function pngUrl(base64: string) {
    return `data:image/png;base64,${base64}`;
}

async function readEditRequest(request: Request) {
    expect(request.method()).toBe('POST');
    expect(await request.headerValue('authorization')).toBeNull();
    const form = await new Response(new Uint8Array(request.postDataBuffer() ?? []), {
        headers: { 'content-type': request.headers()['content-type'] },
    }).formData();
    const images = await Promise.all(form.getAll('image[]').map(async (entry) => {
        if (typeof entry === 'string') throw new Error('Expected an uploaded image in image[]');
        return Buffer.from(await entry.arrayBuffer()).toString('base64');
    }));
    const rawSettings = form.get('aura_settings');
    const settings: unknown = typeof rawSettings === 'string' ? JSON.parse(rawSettings) : undefined;
    return {
        model: form.get('model'), prompt: form.get('prompt'), size: form.get('size'), n: form.get('n'), seed: form.get('seed'),
        settings, images,
    };
}

async function saveResult(page: Page) {
    await expect(page.getByRole('img', { name: 'Generated result', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Save to Archive', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Saved to Archive', exact: true })).toBeDisabled();
}

async function downloadArchive(page: Page, testInfo: TestInfo) {
    await page.getByRole('button', { name: 'Select All', exact: true }).click();
    const downloadEvent = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download as ZIP', exact: true }).click();
    const zipPath = testInfo.outputPath('archive.zip');
    await (await downloadEvent).saveAs(zipPath);
    const zip = await JSZip.loadAsync(await readFile(zipPath));
    const manifest = parseArchiveManifest(JSON.parse(await readZipFile(zip, 'archive-manifest.json').async('text')));
    const lineage = parseLineageManifest(JSON.parse(await readZipFile(zip, 'lineage-manifest.json').async('text')));
    return { zip, manifest, lineage };
}

function readZipFile(zip: JSZip, name: string) {
    const file = zip.file(name);
    if (!file) throw new Error(`The Archive ZIP is missing ${name}`);
    return file;
}

function imageDetails(page: Page) {
    return page.getByRole('dialog', { name: 'Image details' });
}

async function runNativeFixture(context: BrowserContext, upstreamModel: string | null, responseImages: () => { b64_json: string; generation_info?: string }[]) {
    const requests: unknown[] = [];
    const nativeUrl = `${imageOrigin}${upstreamModel ? `/upstream/${upstreamModel}` : ''}/sdcpp/v1`;
    await context.route(`${nativeUrl}/img_gen`, async (route) => {
        expect(route.request().method()).toBe('POST');
        expect(await route.request().headerValue('authorization')).toBeNull();
        requests.push(route.request().postDataJSON());
        return route.fulfill({ headers: cors, json: { id: 'fixture-job' } });
    });
    await context.route(`${nativeUrl}/jobs/fixture-job`, (route) => {
        expect(route.request().method()).toBe('GET');
        const images = responseImages().map((image, index) => ({ index, ...image }));
        return route.fulfill({ headers: cors, json: { status: 'completed', result: { images } } });
    });
    return requests;
}

function attachRequests(testInfo: TestInfo, value: unknown) {
    return testInfo.attach('local-runtime-requests', { body: JSON.stringify(value, null, 2), contentType: 'application/json' });
}

async function openEditorWithGeneratedSource(page: Page, context: BrowserContext, prompt: string, source: string) {
    await context.route(`${imageOrigin}/v1/images/generations`, (route) =>
        route.fulfill({ headers: cors, json: { data: [{ b64_json: source }] } }));
    await openView(page, 'Generate');
    await page.getByLabel('Image model', { exact: true }).selectOption(Z_IMAGE_TURBO_IMAGE_MODEL);
    await page.getByLabel('Prompt', { exact: true }).fill(prompt);
    await page.getByRole('button', { name: 'Generate image', exact: true }).click();
    await saveResult(page);
    await openView(page, 'Archive');
    await page.getByRole('button', { name: `Open image: ${prompt}`, exact: true }).click();
    await imageDetails(page).getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Save as copy', exact: true })).toBeEnabled();
}

function pngSize(base64: string) {
    const bytes = Buffer.from(base64, 'base64');
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

test('MiniMax authorization is limited to the selected local server', async ({ context, page, baseURL }, testInfo) => {
    const unexpected = await routeLocalDiscovery(context, baseURL);
    const otherOrigin = 'http://127.0.0.1:6124';
    let offline = false;
    await page.route(`${otherOrigin}/v1/models`, route => offline ? route.abort() : route.fulfill({ headers: cors, json: {
        data: [{ id: MINIMAX_H3_IMAGE_MODEL, meta: { llamaswap: { aura_model: { ...nativeRuntime, ready: true } } } }],
    } }));
    await page.route(`${otherOrigin}/aura/v1/capabilities`, route => route.fulfill({ status: 404, headers: cors }));
    const settings = await configureImageServer(page);
    const connect = settings.getByRole('button', { name: 'Test connection', exact: true });
    const optIn = settings.getByRole('checkbox', { name: /authorized to use MiniMax/ });
    await connect.click();
    await expect(settings.getByRole('link', { name: 'Community License' })).toBeVisible();
    await expect(settings.getByRole('link', { name: 'Request authorization' })).toBeVisible();
    await settings.screenshot({ path: testInfo.outputPath('minimax-opt-in.png') });
    await optIn.check();
    await expect(optIn).toBeChecked();
    await settings.getByLabel('Server URL', { exact: true }).fill(otherOrigin);
    await settings.getByRole('button', { name: 'Save', exact: true }).click();
    await connect.click();
    await expect(optIn).toBeVisible();
    await expect(optIn).not.toBeChecked();
    await expect(settings.getByLabel('Check model capabilities', { exact: true })).toHaveCount(0);
    await optIn.check();
    await expect(optIn).toBeEnabled();
    offline = true;
    await connect.click();
    await expect(settings.getByText(/Could not reach the local server/)).toBeVisible();
    await expect(optIn).toBeChecked();
    await optIn.click(); // Revoking offline removes the control until the next successful discovery.
    await expect(optIn).toBeHidden();
    await expect(connect).toBeEnabled();
    offline = false;
    await connect.click();
    await expect(optIn).toBeVisible();
    await expect(optIn).not.toBeChecked();
    expect(unexpected).toEqual([]);
});

test('Settings discovers local operations and prompt-only models keep references for MiniMax', async ({ context, page, baseURL }, testInfo) => {
    let kreaReady = false;
    const unexpected = await routeLocalDiscovery(context, baseURL, { kreaReady: () => kreaReady });
    const generations: { prompt: string }[] = [];
    const edits: Awaited<ReturnType<typeof readEditRequest>>[] = [];
    await context.route(`${imageOrigin}/v1/images/generations`, async (route) => {
        expect(route.request().method()).toBe('POST');
        expect(await route.request().headerValue('authorization')).toBeNull();
        generations.push(route.request().postDataJSON());
        return route.fulfill({ headers: cors, json: { data: [{ b64_json: fourColors }] } });
    });
    await context.route(`${imageOrigin}/v1/images/edits`, async (route) => {
        edits.push(await readEditRequest(route.request()));
        return route.fulfill({ headers: cors, json: { data: [{ b64_json: fourColors }] } });
    });
    const settings = await configureImageServer(page);
    const connect = settings.getByRole('button', { name: 'Test connection', exact: true });
    await connect.click();
    const picker = settings.getByLabel('Check model capabilities', { exact: true });
    const optIn = settings.getByRole('checkbox', { name: /authorized to use MiniMax/ });
    await expect(optIn).not.toBeChecked();
    await expect(picker.locator(`option[value="${MINIMAX_H3_IMAGE_MODEL}"]`)).toHaveCount(0);
    await openView(page, 'Generate');
    await expect(page.getByLabel('Image model', { exact: true }).locator(`option[value="${MINIMAX_H3_IMAGE_MODEL}"]`)).toHaveCount(0);
    await openView(page, 'Settings');
    await connect.click();
    await optIn.check();
    for (const id of [...nativeModels, IDEOGRAM_4_6_DEV_IMAGE_MODEL]) {
        await expect(picker.locator(`option[value="${id}"]`)).toHaveCount(1);
    }
    await picker.selectOption(QWEN_IMAGE_LAYERED_IMAGE_MODEL);
    await expect(settings.getByText(/^Weights ready/)).toContainText(nativeRuntime.weightRevision);
    await expect(settings.getByText('Layer decomposition', { exact: true })).toBeVisible();
    await picker.selectOption(KREA_2_TURBO_IMAGE_MODEL);
    await expect(settings.getByRole('alert')).toHaveText('Krea fixture weights are missing.');
    kreaReady = true;
    await connect.click();
    await picker.selectOption(KREA_2_TURBO_IMAGE_MODEL);
    await expect(settings.getByText('Generation', { exact: true })).toBeVisible();

    await openView(page, 'Generate');
    const model = page.getByLabel('Image model', { exact: true });
    await expect(model.locator(`option[value="${QWEN_IMAGE_LAYERED_IMAGE_MODEL}"]`)).toHaveCount(0);
    await expect(model.getByRole('option', { name: 'FLUX 3 Image Klein (preferred)' })).toHaveCount(1);
    await model.selectOption(MINIMAX_H3_IMAGE_MODEL);
    await expect(page.getByText('Steps fixed at 6')).toBeVisible();
    const red = await makePng(page, { width: 96, height: 64, color: '#b02020' });
    const references = page.getByLabel('Add reference images', { exact: true });
    await references.setInputFiles([pngUpload('four-colors', fourColors), pngUpload('red', red)]);
    await page.getByRole('button', { name: 'Move reference 2 earlier', exact: true }).click();
    const prompt = page.getByLabel('Prompt', { exact: true });
    const generate = page.getByRole('button', { name: 'Generate image', exact: true });
    for (const [id, text] of [
        [Z_IMAGE_TURBO_IMAGE_MODEL, 'A sign reading OPEN and 開門'],
        [KREA_2_TURBO_IMAGE_MODEL, 'A graphite sketch of a blue hour street'],
        [MOSS_IMAGE_SFT_IMAGE_MODEL, 'A red bicycle poster'],
    ]) {
        await model.selectOption(id);
        const steps = page.getByRole('spinbutton', { name: 'Steps', exact: true });
        await expect(steps).toHaveValue('');
        await expect(page.getByRole('button', { name: id === MOSS_IMAGE_SFT_IMAGE_MODEL ? 'Recommended: 20' : 'Recommended: 8' })).toBeVisible();
        if (id === Z_IMAGE_TURBO_IMAGE_MODEL) await steps.fill('5');
        await expect(page.getByText(/uses text only\. Your selected references will be kept/)).toBeVisible();
        await expect(page.getByRole('button', { name: /^Preview reference/ })).toHaveCount(2);
        await prompt.fill(text);
        await generate.click();
        await saveResult(page);
        expect(generations.at(-1)).toMatchObject({ model: id, prompt: expect.stringContaining(text), size: '1024x1024', n: 1 });
        const args = JSON.parse(generations.at(-1)!.prompt.split('<sd_cpp_extra_args>')[1].split('</')[0]);
        expect(args.sample_params).toEqual(id === Z_IMAGE_TURBO_IMAGE_MODEL ? { sample_steps: 5 } : undefined);
    }
    expect(edits).toHaveLength(0);
    await model.selectOption(MINIMAX_H3_IMAGE_MODEL);
    const miniMaxPrompt = 'Compose the red reference before the color grid';
    await prompt.fill(miniMaxPrompt);
    await references.setInputFiles([pngUpload('extra-a', red), pngUpload('extra-b', fourColors), pngUpload('extra-c', red)]);
    await expect(generate).toBeDisabled();
    await expect(page.getByText(/accepts at most 4 images for generation\. This request has 5/)).toBeVisible();
    expect(edits).toHaveLength(0);
    for (const index of [5, 4, 3]) await page.getByRole('button', { name: `Remove reference ${index}`, exact: true }).click();
    await generate.click();
    await saveResult(page);
    expect(edits).toEqual([expect.objectContaining({ model: MINIMAX_H3_IMAGE_MODEL, size: '1024x1024', images: [red, fourColors] })]);
    await openView(page, 'Archive');
    await page.reload();
    await page.getByRole('button', { name: `Open image: ${miniMaxPrompt}`, exact: true }).click();
    await imageDetails(page).getByRole('button', { name: 'Load in Generate', exact: true }).click();
    await expect(model).toHaveValue(MINIMAX_H3_IMAGE_MODEL);
    await generate.click();
    await expect(page.getByRole('img', { name: 'Generated result', exact: true })).toBeVisible();
    expect(edits).toEqual([edits[0], edits[0]]);
    expect(unexpected).toEqual([]);
    await openView(page, 'Settings');
    await connect.click();
    await expect(optIn).toBeChecked();
    await optIn.uncheck();
    await expect(optIn).not.toBeChecked();
    await openView(page, 'Generate');
    await expect(page.getByText(/MiniMax-H3-Image is disabled/)).toBeVisible();
    await expect(generate).toBeDisabled();
    expect(edits).toHaveLength(2);
    await attachRequests(testInfo, { generations, edits });
});

async function openNativeGeneration(context: BrowserContext, page: Page, baseURL?: string) {
    const unexpected = await routeLocalDiscovery(context, baseURL, { directMoss: true });
    await configureImageServer(page);
    await openView(page, 'Generate');
    await page.getByLabel('Image model', { exact: true }).selectOption(MOSS_IMAGE_SFT_IMAGE_MODEL);
    await page.getByRole('combobox', { name: 'Prompt mode', exact: true }).selectOption({ label: 'Layout JSON' });
    await page.getByLabel('JSON prompt', { exact: true }).fill(JSON.stringify({
        bbox_format: 'yxyx', bbox_coord_space: 'abs_centralized', summary: { caption: 'A bicycle poster' },
        items: [{ label: 'object', caption: 'A red bicycle', bbox: [-100, -300, 450, 300] }],
    }));
    return {
        unexpected,
        generate: page.getByRole('button', { name: 'Generate image', exact: true }),
        stop: page.getByRole('button', { name: 'Stop generation', exact: true }),
        result: page.getByRole('img', { name: 'Generated result', exact: true }),
    };
}

async function mockNativeJobs(context: BrowserContext, respond: (path: string, route: Route) => Promise<void>) {
    const requests: string[] = [];
    const api = `${imageOrigin}/sdcpp/v1/`;
    await context.route(`${api}**`, (route) => {
        const path = route.request().url().slice(api.length);
        requests.push(`${route.request().method()} ${path}`);
        return respond(path, route);
    });
    return requests;
}

function completedJob(b64_json: string) {
    return { status: 'completed', result: { images: [{ index: 0, b64_json }] } };
}

test('Single Shot stops a queued native job, keeps the previous result and allows slow inference', async ({ context, page, baseURL }, testInfo) => {
    await page.clock.install();
    const { unexpected, generate, stop, result } = await openNativeGeneration(context, page, baseURL);
    const nextImage = await makePng(page, { width: 128, height: 128, color: 'blue' });
    const jobs = ['first', 'queued', 'slow'];
    const requests = await mockNativeJobs(context, async (path, route) => {
        if (path === 'img_gen') return route.fulfill({ headers: cors, json: { id: jobs.shift() } });
        if (path === 'jobs/queued') return route.fulfill({ headers: cors, json: { status: 'queued' } });
        if (path === 'jobs/queued/cancel') return route.fulfill({ headers: cors, json: { status: 'cancelled' } });
        if (path === 'jobs/slow' && requests.filter((call) => call === 'GET jobs/slow').length < 4) {
            // Each response arrives in time even though inference takes a full minute.
            await page.clock.fastForward(20_000);
            return route.fulfill({ headers: cors, json: { status: 'generating' } });
        }
        return route.fulfill({ headers: cors, json: completedJob(path === 'jobs/first' ? fourColors : nextImage) });
    });

    await generate.click();
    await saveResult(page);
    await generate.click();
    await expect.poll(() => requests.filter((call) => call === 'GET jobs/queued').length).toBeGreaterThanOrEqual(2);
    await expect(stop).toBeVisible();
    await stop.click();
    await expect(page.getByRole('status').filter({ hasText: 'Generation cancelled' })).toBeVisible();
    await expect(result).toHaveAttribute('src', pngUrl(fourColors));
    await generate.click();
    await expect(result).toHaveAttribute('src', pngUrl(nextImage));
    expect(requests.filter((call) => call.endsWith('/cancel'))).toEqual(['POST jobs/queued/cancel']);
    expect(requests.slice(requests.indexOf('POST jobs/queued/cancel'))).not.toContain('GET jobs/queued');
    expect(unexpected).toEqual([]);
    await writeFile(testInfo.outputPath('jobs.json'), JSON.stringify(requests, null, 2));
});

test('Single Shot stops a stalled native job before or after acknowledgement and ignores late results', async ({ context, page, baseURL }, testInfo) => {
    const { unexpected, generate, stop, result } = await openNativeGeneration(context, page, baseURL);
    const nextImage = await makePng(page, { width: 128, height: 128, color: 'green' });
    const jobs = ['stalled', 'late', 'retry'];
    let release!: () => void;
    const stalled = new Promise<void>((resolve) => { release = resolve; });
    const requests = await mockNativeJobs(context, async (path, route) => {
        if (path === 'img_gen') {
            const id = jobs.shift();
            if (id === 'late') await stalled;
            return route.fulfill({ headers: cors, json: { id } });
        }
        if (path === 'jobs/stalled/cancel') return route.fulfill({ headers: cors, status: 404 });
        if (path === 'jobs/late/cancel') return route.fulfill({ headers: cors, json: { status: 'cancelled' } });
        if (path === 'jobs/stalled') await stalled;
        return route.fulfill({ headers: cors, json: completedJob(path === 'jobs/retry' ? nextImage : fourColors) });
    });

    await generate.click();
    await expect.poll(() => requests).toContain('GET jobs/stalled');
    await stop.click();
    await expect.poll(() => requests).toContain('POST jobs/stalled/cancel');
    await expect(page.getByRole('status').filter({ hasText: /has not confirmed cancellation/ })).toBeVisible();
    await generate.click();
    await expect.poll(() => requests.filter((call) => call === 'POST img_gen').length).toBe(2);
    await stop.click();
    await expect(page.getByRole('status').filter({ hasText: /has not confirmed cancellation/ })).toBeVisible();
    await generate.click();
    await expect(result).toHaveAttribute('src', pngUrl(nextImage));
    release();
    await expect.poll(() => requests).toContain('POST jobs/late/cancel');
    await saveResult(page);
    await expect(result).toHaveAttribute('src', pngUrl(nextImage));
    await expect(page.getByText('Generation cancelled.')).toHaveCount(0);
    expect(requests).not.toContain('GET jobs/late');
    expect(unexpected).toEqual([]);
    await writeFile(testInfo.outputPath('jobs.json'), JSON.stringify(requests, null, 2));
});

test('Single Shot recovers when model discovery stalls before a native job', async ({ context, page, baseURL }, testInfo) => {
    await page.clock.install();
    const { unexpected, generate, result } = await openNativeGeneration(context, page, baseURL);
    await expect(generate).toBeEnabled();
    const requests = await mockNativeJobs(context, async (path, route) => route.fulfill({
        headers: cors, json: path === 'img_gen' ? { id: 'retry' } : completedJob(fourColors),
    }));
    const models = `${imageOrigin}/v1/models`;
    await context.route(models, () => {}, { times: 1 });
    const waiting = page.waitForRequest(models);
    await generate.click();
    await waiting;
    await page.clock.fastForward(180_000);
    const dialog = page.getByRole('dialog', { name: 'Generate error', exact: true });
    await expect(dialog.getByRole('alert')).toContainText(/could not reach|timed out/i);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    expect(requests).toEqual([]);
    await generate.click();
    await expect(result).toHaveAttribute('src', pngUrl(fourColors));
    expect(unexpected).toEqual([]);
    await writeFile(testInfo.outputPath('jobs.json'), JSON.stringify(requests, null, 2));
});

test('Single Shot times out an unanswered native job request and explains unconfirmed cancellation', async ({ context, page, baseURL }, testInfo) => {
    await page.clock.install();
    const { unexpected, generate } = await openNativeGeneration(context, page, baseURL);
    const requests = await mockNativeJobs(context, async (path, route) => {
        if (path === 'img_gen') return route.fulfill({ headers: cors, json: { id: 'timeout' } });
        if (path === 'jobs/timeout/cancel') return route.fulfill({ headers: cors, status: 503 });
        // Leave the status request unanswered.
    });
    await generate.click();
    await expect.poll(() => requests).toContain('GET jobs/timeout');
    await page.clock.fastForward(180_000);
    const dialog = page.getByRole('dialog', { name: 'Generate error', exact: true });
    await expect(dialog.getByRole('alert')).toContainText(/timed out.*did not confirm cancellation/i);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(generate).toBeEnabled();
    expect(requests).toContain('POST jobs/timeout/cancel');
    expect(unexpected).toEqual([]);
    await writeFile(testInfo.outputPath('jobs.json'), JSON.stringify(requests, null, 2));
});

test('direct MOSS rejects bad coordinates and replays literal Unicode JSON with the submitted seed', async ({ context, page, baseURL }, testInfo) => {
    const unexpected = await routeLocalDiscovery(context, baseURL, { directMoss: true });
    const jobs = await runNativeFixture(context, null, () => [
        { b64_json: fourColors, generation_info: 'Steps: 8, Sampler: euler, CFG scale: 1' },
    ]);
    const settings = await configureImageServer(page);
    await settings.getByRole('button', { name: 'Test connection', exact: true }).click();
    await settings.getByLabel('Check model capabilities', { exact: true }).selectOption(MOSS_IMAGE_SFT_IMAGE_MODEL);
    await expect(settings.getByText(/sdcpp.*fixture-native-build.* · direct/)).toBeVisible();
    await openView(page, 'Generate');
    await page.getByLabel('Image model', { exact: true }).selectOption(MOSS_IMAGE_SFT_IMAGE_MODEL);
    await page.locator('summary').filter({ hasText: 'Style & mood' }).click();
    await page.getByRole('combobox', { name: 'Style', exact: true }).selectOption({ index: 1 });
    await page.getByRole('combobox', { name: 'Prompt mode', exact: true }).selectOption({ label: 'Layout JSON' });
    const layout = {
        bbox_format: 'yxyx', bbox_coord_space: 'abs_centralized',
        summary: { caption: 'A bicycle poster with literal bilingual lettering' },
        items: [
            { label: 'text', caption: 'Lettering above the bicycle', text: 'RADTAG · 自転車', bbox: [-210, -300, -110, 300] },
            { label: 'object', caption: 'A red bicycle', bbox: [-90, -300, 210, 300] },
        ],
    };
    const prompt = page.getByLabel('JSON prompt', { exact: true });
    const generate = page.getByRole('button', { name: 'Generate image', exact: true });
    await prompt.fill(JSON.stringify({ ...layout, items: [{ ...layout.items[0], bbox: [-600, -450, -150, 450] }] }));
    await generate.click();
    const error = page.getByRole('dialog', { name: 'Generate error', exact: true });
    await expect(error.getByRole('alert')).toContainText('coordinates within the selected dimensions');
    expect(jobs).toHaveLength(0);
    await error.getByRole('button', { name: 'Close', exact: true }).click();
    await prompt.fill('{"items":');
    await generate.click();
    await expect(error.getByRole('alert')).toContainText('valid JSON');
    expect(jobs).toHaveLength(0);
    await error.getByRole('button', { name: 'Close', exact: true }).click();
    const width = page.getByLabel('Width (px)', { exact: true });
    const height = page.getByLabel('Height (px)', { exact: true });
    const seed = page.getByLabel('Seed', { exact: true });
    await width.fill('640');
    await height.fill('448');
    await seed.fill('42');
    const literalLayout = JSON.stringify(layout, null, 2);
    await prompt.fill(literalLayout);
    await page.getByRole('button', { name: 'Autopilot', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Create starting prompt', exact: true })).toBeDisabled();
    await expect(page.getByText(/Use Single Shot to run a JSON prompt/)).toBeVisible();
    await page.getByRole('button', { name: 'Single Shot', exact: true }).click();
    const steps = page.getByRole('spinbutton', { name: 'Steps', exact: true });
    await steps.fill('2.5');
    await expect(generate).toBeDisabled();
    await page.getByRole('button', { name: 'Recommended: 20' }).click();
    await expect(steps).toHaveValue('20');
    await steps.fill('8');
    await generate.click();
    await saveResult(page);
    expect(jobs).toEqual([expect.objectContaining({ prompt: literalLayout, width: 640, height: 448, seed: 42 })]);
    await openView(page, 'Archive');
    await page.reload();
    const { manifest, lineage } = await downloadArchive(page, testInfo);
    const savedRun = manifest.images[0]?.actualParameters?.localRun;
    expect(savedRun).toEqual({
        ...nativeRuntime, model: MOSS_IMAGE_SFT_IMAGE_MODEL, originalPrompt: literalLayout, effectiveCaption: literalLayout,
        options: { steps: 8, promptMode: 'json', width: 640, height: 448, seed: 42 },
        actual: { width: 128, height: 128, steps: 8, sampler: 'euler', guidanceScale: 1 },
    });
    expect(manifest.images).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ seed: savedRun?.options.seed, sample_params: { sample_steps: 8 } });
    expect(lineage.steps).toEqual([expect.objectContaining({
        metadata: expect.objectContaining({ actualParameters: expect.objectContaining({ localRun: savedRun }) }),
    })]);
    await page.getByRole('button', { name: /^Open image:/ }).click();
    await imageDetails(page).getByRole('button', { name: 'Load in Generate', exact: true }).click();
    await expect(prompt).toHaveValue(literalLayout);
    await expect(steps).toHaveValue('8');
    await expect(width).toHaveValue('640');
    await expect(height).toHaveValue('448');
    await expect(seed).toHaveValue('42');
    await generate.click();
    await expect(page.getByRole('img', { name: 'Generated result', exact: true })).toBeVisible();
    expect(jobs).toEqual([jobs[0], jobs[0]]);
    expect(unexpected).toEqual([]);
    await attachRequests(testInfo, jobs);
});

test('FLUX uses local captioning, reconciles box coordinates and enforces the ten-image limit in Autopilot', async ({ context, page, baseURL }, testInfo) => {
    const unexpected = await routeLocalDiscovery(context, baseURL);
    const jobs = await runNativeFixture(context, FLUX_3_IMAGE_KLEIN_IMAGE_MODEL, () => [{ b64_json: fourColors }]);
    const visionRequests: unknown[] = [];
    const locked = { id: 'bicycle', desc: 'a red bicycle', bbox: [250, 100, 750, 900] };
    const effectiveCaption = `A poster reading "RADTAG" above <bicycle>. ${JSON.stringify([locked])}`;
    await context.route(`${visionOrigin}/v1/chat/completions`, async (route) => {
        expect(route.request().method()).toBe('POST');
        expect(await route.request().headerValue('authorization')).toBeNull();
        visionRequests.push(route.request().postDataJSON());
        const content = visionRequests.length === 1
            ? `A poster reading "RADTAG" above <bicycle>. ${JSON.stringify([{ ...locked, bbox: [251, 101, 751, 901] }])}`
            : JSON.stringify({ score: 100, feedback: ['The bicycle and title are distinct.'] });
        return route.fulfill({ headers: cors, json: { choices: [{ message: { content } }] } });
    });
    await configureImageServer(page);
    await page.getByLabel('Reasoning server URL', { exact: true }).fill(visionOrigin);
    await page.getByLabel('Local model ID', { exact: true }).fill(visionModel);
    await page.getByRole('button', { name: 'Save local reasoning', exact: true }).click();
    await openView(page, 'Generate');
    await page.getByLabel('Image model', { exact: true }).selectOption(FLUX_3_IMAGE_KLEIN_IMAGE_MODEL);
    await page.getByRole('button', { name: 'Recommended: 16' }).click();
    const ordered = await Promise.all(Array.from({ length: 10 }, (_, index) =>
        makePng(page, { width: 64 + index, height: 64, color: '#0030a0' })));
    const references = page.getByLabel('Add reference images', { exact: true });
    await references.setInputFiles([...ordered, fourColors].map((image, index) => pngUpload(`reference-${index}`, image)));
    await page.getByText('FLUX bounding boxes', { exact: true }).click();
    await page.getByLabel('Bounding boxes JSON', { exact: true }).fill(JSON.stringify([{ ...locked, bbox: [0.25, 0.1, 0.75, 0.9] }]));
    await page.getByRole('button', { name: 'Autopilot', exact: true }).click();
    await page.getByLabel('Reasoning model', { exact: true }).selectOption({ label: 'Local vision model' });
    await page.getByLabel('Goal', { exact: true }).fill('A RADTAG bicycle poster using the supplied references');
    const prompt = 'Set the word RADTAG above the red bicycle';
    await page.getByLabel('Starting prompt', { exact: true }).fill(prompt);
    const run = page.getByRole('button', { name: 'Run Autopilot', exact: true });
    await expect(run).toBeDisabled();
    await expect(page.getByText(/accepts at most 10 images for generation\. This request has 11/)).toBeVisible();
    expect(visionRequests).toHaveLength(0);
    expect(jobs).toHaveLength(0);
    await page.getByRole('button', { name: 'Remove reference 11', exact: true }).click();
    await run.click();
    await page.getByRole('button', { name: 'Confirm Run', exact: true }).click();
    await expect(page.getByText('Best Autopilot Result: iteration 1', { exact: true })).toBeVisible();
    await saveResult(page);

    expect(visionRequests).toHaveLength(2);
    expect(visionRequests[0]).toMatchObject({
        model: visionModel,
        reasoning_effort: 'none',
        messages: [
            { role: 'system', content: expect.stringContaining('The attached references are in order.') },
            { role: 'user', content: [
                { type: 'text', text: expect.stringContaining(JSON.stringify([locked])) },
                ...ordered.map((image) => ({ type: 'image_url', image_url: { url: pngUrl(image) } })),
            ] },
        ],
    });
    expect(visionRequests[1]).toMatchObject({ model: visionModel, response_format: { type: 'json_schema' } });
    expect(visionRequests[1]).not.toHaveProperty('reasoning_effort');
    expect(jobs).toEqual([expect.objectContaining({ prompt: effectiveCaption, ref_images: ordered.map(pngUrl), sample_params: { sample_steps: 16 }, seed: expect.any(Number) })]);
    await openView(page, 'Archive');
    await page.getByRole('button', { name: `Open image: ${prompt}`, exact: true }).click();
    await imageDetails(page).locator('.lineage-entry').filter({ hasText: 'Autopilot Iteration' })
        .getByRole('button', { name: 'Load in Generate', exact: true }).click();
    await page.getByRole('button', { name: 'Single Shot', exact: true }).click();
    await page.getByRole('button', { name: 'Generate image', exact: true }).click();
    await expect(page.getByRole('img', { name: 'Generated result', exact: true })).toBeVisible();
    expect(visionRequests).toHaveLength(2);
    expect(jobs).toEqual([jobs[0], jobs[0]]);
    expect(unexpected).toEqual([]);
    await attachRequests(testInfo, { visionRequests, jobs });
});

const ideogramStartup = 'The Ideogram runtime and offline screening are loading. Try again shortly.';

test('direct Ideogram stays selectable while loading and stops polling after switching models', async ({ context, page, baseURL }, testInfo) => {
    await page.clock.install();
    const unexpected = await routeLocalDiscovery(context, baseURL);
    let checks = 0;
    await context.route(`${imageOrigin}/aura/v1/capabilities`, route => {
        checks++;
        return route.fulfill({ headers: cors, json: { models: [{
            id: IDEOGRAM_4_6_DEV_IMAGE_MODEL, ...ideogramNative, ready: false, reason: ideogramStartup,
        }] } });
    });
    await configureImageServer(page);
    await openView(page, 'Generate');
    const model = page.getByLabel('Image model', { exact: true });
    await model.selectOption(IDEOGRAM_4_6_DEV_IMAGE_MODEL);
    await expect.poll(() => checks).toBeGreaterThanOrEqual(3);
    await model.selectOption(FLUX_2_KLEIN_4B_IMAGE_MODEL);
    await expect(page.getByText(/Waiting for Ideogram/)).toBeHidden();
    const stoppedAt = checks;
    await page.clock.fastForward(10_000);
    expect(checks).toBe(stoppedAt);
    await model.selectOption(IDEOGRAM_4_6_DEV_IMAGE_MODEL);
    await expect.poll(() => checks).toBeGreaterThan(stoppedAt + 1);
    await page.clock.fastForward(301_000);
    await expect(page.getByText(/still loading after five minutes/)).toBeVisible();
    expect(unexpected).toEqual([]);
    await writeFile(testInfo.outputPath('ideogram-timeout.json'), JSON.stringify({ stoppedAt, checks }));
});

test('Ideogram waits for screening on cold start and recovers from a startup 503 before inference', async ({ context, page, baseURL }, testInfo) => {
    const unexpected = await routeLocalDiscovery(context, baseURL, { ideogram: () => ideogramNative });
    const events: string[] = [];
    let loading = true;
    let attempts = 0;
    await context.route(`${imageOrigin}/upstream/${IDEOGRAM_4_6_DEV_IMAGE_MODEL}/aura/v1/capabilities`, route => {
        events.push(loading ? 'loading' : 'ready');
        return route.fulfill({ headers: cors, json: { models: [{
            id: IDEOGRAM_4_6_DEV_IMAGE_MODEL, ...ideogramNative, ready: !loading, reason: loading ? ideogramStartup : undefined,
        }] } });
    });
    await context.route(`${imageOrigin}/v1/images/generations`, route => {
        const { prompt } = route.request().postDataJSON();
        events.push('submit');
        expect(loading).toBe(false);
        if (++attempts === 1) {
            loading = true;
            return route.fulfill({ status: 503, headers: cors, json: { error: { message: ideogramStartup } } });
        }
        if (attempts > 2) {
            return route.fulfill({ status: 503, headers: cors, json: { error: { message: 'Screening weights missing.' } } });
        }
        return route.fulfill({ headers: cors, json: { data: [{
            b64_json: fourColors, aura_metadata: { ...ideogramNative, effectiveCaption: prompt, steps: 12, seed: 33 },
        }] } });
    });
    await configureImageServer(page);
    await openView(page, 'Generate');
    await page.getByLabel('Image model', { exact: true }).selectOption(IDEOGRAM_4_6_DEV_IMAGE_MODEL);
    await page.getByLabel('Prompt', { exact: true }).fill('A red teapot');
    const generate = page.getByRole('button', { name: 'Generate image', exact: true });
    await expect.poll(() => events.includes('loading')).toBe(true);
    await expect(page.getByRole('status').filter({ hasText: 'Waiting for Ideogram' })).toBeVisible();
    await expect(generate).toBeDisabled();
    loading = false;
    await expect(generate).toBeEnabled();
    await generate.click();
    await expect.poll(() => events.at(-1)).toBe('loading');
    loading = false;
    await saveResult(page);
    expect(attempts).toBe(2);
    await generate.click();
    await expect(page.getByRole('dialog', { name: 'Generate error' })).toContainText('Screening weights missing.');
    expect(attempts).toBe(3);
    expect(unexpected).toEqual([]);
    await writeFile(testInfo.outputPath('ideogram-startup.json'), JSON.stringify(events));
});

test('Ideogram gates adapter controls and replays the saved caption, seed and LoRA for its result slot', async ({ context, page, baseURL }, testInfo) => {
    let runtime: typeof ideogramNative | typeof ideogramFull = ideogramNative;
    const unexpected = await routeLocalDiscovery(context, baseURL, { ideogram: () => runtime });
    const edits: Awaited<ReturnType<typeof readEditRequest>>[] = [];
    const effectiveCaption = '{"caption":"A hand-inked RADTAG lettering study · 自転車"}';
    const adapter = { id: 'ink', revision: 'ink-v1', strength: 0.65 };
    const settings = await configureImageServer(page);
    await settings.getByRole('button', { name: 'Test connection', exact: true }).click();
    await settings.getByLabel('Check model capabilities', { exact: true }).selectOption(IDEOGRAM_4_6_DEV_IMAGE_MODEL);
    await expect(settings.getByText(/ideogram-native.*fixture-native-adapter/)).toBeVisible();
    await expect(settings.getByText('Generation · Reference edits', { exact: true })).toBeVisible();
    await openView(page, 'Generate');
    await page.getByLabel('Image model', { exact: true }).selectOption(IDEOGRAM_4_6_DEV_IMAGE_MODEL);
    const promptMode = page.getByRole('combobox', { name: 'Prompt mode', exact: true });
    await expect(promptMode).toHaveValue('plain');
    await expect(promptMode.getByRole('option', { name: 'Magic Prompt' })).toHaveCount(0);
    await expect(page.getByLabel('Image LoRA', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Steps fixed at 12')).toBeVisible();

    const updatedNative = { ...ideogramNative, features: { samplingSteps: true } };
    runtime = updatedNative;
    await page.reload();
    await expect(page.getByRole('button', { name: 'Recommended: 12' })).toBeEnabled();
    await expect(page.getByText('Advanced sampling', { exact: true })).toHaveCount(0);

    runtime = ideogramFull;
    await page.reload();
    await expect(promptMode).toHaveValue('magic');
    const portrait = await makePng(page, { width: 1000, height: 750, color: '#202040' });
    const resized = await makePng(page, { width: 992, height: 752, color: '#202040' });
    await context.route(`${imageOrigin}/v1/images/edits`, async (route) => {
        const request = await readEditRequest(route.request());
        edits.push(request);
        const { runtime, runtimeRevision, weightRevision } = ideogramFull;
        const result = (seed: number) => ({
            b64_json: request.size ? resized : portrait,
            aura_metadata: {
                runtime, runtimeRevision, weightRevision, effectiveCaption, seed,
                width: request.size ? 992 : 1000, height: request.size ? 752 : 750,
                steps: edits.length <= 2 ? 14 : 12, sampler: 'euler', snapback: edits.length <= 2,
                ...(edits.length <= 2 ? { adapter, guidanceScale: 2, negativePrompt: 'smudges' } : {}),
            },
        });
        const data = edits.length === 1
            ? [result(41), { error: 'The local output filter rejected slot two.', aura_metadata: result(42).aura_metadata }, result(43)]
            : [result(Number(request.seed))];
        return route.fulfill({ headers: cors, json: { data } });
    });
    const originalPrompt = 'Blend the color study into the ink poster';
    await page.getByLabel('Prompt', { exact: true }).fill(originalPrompt);
    await page.getByLabel('Add reference images', { exact: true }).setInputFiles([pngUpload('poster', portrait), pngUpload('study', fourColors)]);
    const snapback = page.getByRole('checkbox', { name: 'Snapback', exact: true });
    await expect(snapback).toBeChecked();
    const width = page.getByLabel('Width (px)', { exact: true });
    const height = page.getByLabel('Height (px)', { exact: true });
    await width.fill('1001');
    await height.fill('752');
    await page.getByRole('button', { name: 'Generate image', exact: true }).click();
    const error = page.getByRole('dialog', { name: 'Generate error', exact: true });
    await expect(error.getByRole('alert')).toContainText('multiples of 16 pixels');
    expect(edits).toHaveLength(0);
    await error.getByRole('button', { name: 'Close', exact: true }).click();
    await width.clear();
    await height.clear();
    await page.getByLabel('BATCH SIZE', { exact: true }).selectOption('3');
    await page.getByLabel('Seed', { exact: true }).fill('41');
    const lora = page.getByRole('combobox', { name: 'Image LoRA', exact: true });
    await lora.selectOption('ink');
    await page.getByLabel('LoRA strength', { exact: true }).fill('0.65');
    await page.getByText('Advanced sampling', { exact: true }).click();
    await page.getByLabel('Steps', { exact: true }).fill('14');
    await page.getByLabel('Guidance scale', { exact: true }).fill('2');
    await page.getByLabel('Negative prompt', { exact: true }).fill('smudges');
    await page.getByRole('button', { name: 'Generate 3 images', exact: true }).click();
    await expect(page.getByRole('img', { name: 'Generated result 1', exact: true })).toHaveJSProperty('naturalWidth', 1000);
    await expect(page.getByText('The local output filter rejected slot two.', { exact: true })).toBeVisible();
    const third = page.locator('.result-slot-card').filter({ has: page.getByRole('img', { name: 'Generated result 3', exact: true }) });
    await expect(third.getByRole('img')).toHaveJSProperty('naturalHeight', 750);
    await expect(third.getByText(/^Generation details/)).toContainText('Ideogram 4.6 dev');
    await third.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(third.getByRole('button', { name: 'Saved', exact: true })).toBeDisabled();
    expect(edits).toEqual([{
        model: IDEOGRAM_4_6_DEV_IMAGE_MODEL, prompt: originalPrompt, size: null, n: '3', seed: '41', images: [portrait, fourColors],
        settings: {
            runtime: ideogramFull.runtime, runtimeRevision: ideogramFull.runtimeRevision, weightRevision: ideogramFull.weightRevision,
            promptMode: 'magic', captionValidation: 'strict', steps: 14, adapter, guidanceScale: 2, negativePrompt: 'smudges',
        },
    }]);

    const failedSlot = page.locator('.result-slot-card').filter({ hasText: 'The local output filter rejected slot two.' });
    const expectFailedSeed = async () => {
        await failedSlot.getByText(/^Generation details/).click();
        const seedRow = failedSlot.locator('.actual-parameter-row').filter({ has: page.getByText('Seed', { exact: true }) });
        await expect(seedRow.getByText('42', { exact: true })).toBeVisible();
    };
    await expectFailedSeed();
    await page.reload();
    await expectFailedSeed();

    await openView(page, 'Archive');
    await page.reload();
    const { zip, manifest } = await downloadArchive(page, testInfo);
    expect(manifest.images).toHaveLength(1);
    const [image] = manifest.images;
    expect(image.actualParameters?.localRun).toMatchObject({
        model: IDEOGRAM_4_6_DEV_IMAGE_MODEL, runtime: ideogramFull.runtime, runtimeRevision: ideogramFull.runtimeRevision,
        weightRevision: ideogramFull.weightRevision, originalPrompt, effectiveCaption, seed: 43,
        options: { promptMode: 'magic', seed: 41, adapter },
        actual: { adapter, width: 1000, height: 750, steps: 14, sampler: 'euler', snapback: true },
    });
    expect(await Promise.all(image.references.map(({ fileName }) => readZipFile(zip, fileName).async('base64')))).toEqual([portrait, fourColors]);
    await page.getByRole('button', { name: /^Open image:/ }).click();
    const summary = imageDetails(page).locator('.sidebar-grid');
    await expect(summary.getByText('4:3', { exact: true })).toBeVisible();
    await expect(summary.getByText('1000 × 750', { exact: true })).toBeVisible();
    await imageDetails(page).getByRole('button', { name: 'Load in Generate', exact: true }).click();
    await page.getByRole('dialog', { name: 'Replace unsaved results?' }).getByRole('button', { name: 'Continue' }).click();
    const generate = page.getByRole('button', { name: 'Generate image', exact: true });
    await generate.click();
    await expect(page.getByRole('img', { name: 'Generated result', exact: true })).toBeVisible();
    expect(edits[1]).toMatchObject({ n: '1', seed: '43', images: [portrait, fourColors], settings: { effectiveCaption, adapter } });

    await lora.selectOption('');
    await snapback.uncheck();
    await width.fill('992');
    await height.fill('752');
    await expect(snapback).toBeDisabled();
    await generate.click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.getByRole('img', { name: 'Generated result', exact: true })).toHaveJSProperty('naturalWidth', 992);
    expect(edits[2]).toMatchObject({ size: '992x752', settings: { snapback: false } });
    expect(edits[2].settings).not.toHaveProperty('adapter');
    expect(edits[2].settings).not.toHaveProperty('negativePrompt');
    expect(edits[2].settings).not.toHaveProperty('effectiveCaption');
    expect(unexpected).toEqual([]);
    await attachRequests(testInfo, edits);
});

test('MiniMax Editor puts its target and context before reordered references and replays those exact inputs', async ({ context, page, baseURL }, testInfo) => {
    const unexpected = await routeLocalDiscovery(context, baseURL);
    const edits: Awaited<ReturnType<typeof readEditRequest>>[] = [];
    const settings = await configureImageServer(page);
    await settings.getByRole('button', { name: 'Test connection', exact: true }).click();
    await settings.getByRole('checkbox', { name: /authorized to use MiniMax/ }).check();
    const composition = await makePng(page, { width: 160, height: 128, color: '#503090' });
    const target = await makePng(page, { width: 96, height: 64, color: '#b02020' });
    const left = await makePng(page, { width: 32, height: 48, color: '#208000' });
    const right = await makePng(page, { width: 48, height: 32, color: '#0040df' });
    await context.route(`${imageOrigin}/v1/images/edits`, async (route) => {
        edits.push(await readEditRequest(route.request()));
        return route.fulfill({ headers: cors, json: { data: [{ b64_json: target }] } });
    });
    const sourceName = 'MiniMax Editor source';
    await openEditorWithGeneratedSource(page, context, sourceName, composition);
    await page.getByLabel('Add image layers', { exact: true }).setInputFiles(pngUpload('Target', target));
    await page.getByRole('button', { name: /^Target\.png 100%$/ }).click();
    await page.locator('.ai-edit-section > summary').click();
    const model = page.getByRole('combobox', { name: 'Image model', exact: true });
    await model.selectOption(MINIMAX_H3_IMAGE_MODEL);
    await expect(model.locator(`option[value="${MOSS_IMAGE_SFT_IMAGE_MODEL}"]`)).toHaveCount(0);
    const prompt = 'Tint the selected red layer using the blue reference first';
    await page.getByLabel('AI transformation prompt', { exact: true }).fill(prompt);
    const references = page.locator('.editor-container').getByLabel('Add reference images', { exact: true });
    await references.setInputFiles([pngUpload('left', left), pngUpload('right', right), pngUpload('extra', fourColors)]);
    const transform = page.getByRole('button', { name: 'Transform with AI', exact: true });
    const limitError = /accepts at most 4 images for AI transforms including the target and any composition context\. This request has 5/;
    await expect(page.getByText(limitError)).toBeVisible();
    await transform.click();
    await expect(page.getByRole('alert')).toContainText(limitError);
    expect(edits).toHaveLength(0);
    await page.getByRole('button', { name: 'Remove reference 3', exact: true }).click();
    await page.getByRole('button', { name: 'Move reference 2 earlier', exact: true }).click();
    await transform.click();
    const resultName = page.getByRole('textbox', { name: 'AI result name', exact: true });
    await expect(resultName).toBeVisible();
    expect(edits).toHaveLength(1);
    expect(edits[0]).toMatchObject({ model: MINIMAX_H3_IMAGE_MODEL, prompt: expect.stringContaining(prompt), n: '1', size: '96x64' });
    expect(edits[0].images.slice(0, 2).map(pngSize)).toEqual([[96, 64], [160, 128]]);
    expect(edits[0].images.slice(2)).toEqual([right, left]);
    await page.getByRole('button', { name: 'Save as copy', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
    await page.reload();
    const { zip, lineage } = await downloadArchive(page, testInfo);
    const editStep = lineage.steps.find((step) => step.metadata.model === MINIMAX_H3_IMAGE_MODEL);
    const localInputs = parseLocalRunInputAssets(editStep?.metadata.localRunInputs);
    if (localInputs?.kind !== 'edit' || !localInputs.compositionContext) throw new Error('The saved edit is missing its ordered inputs');
    expect(localInputs.targetDimensions).toEqual({ width: 96, height: 64 });
    const inputs = await Promise.all([localInputs.target, localInputs.compositionContext, ...localInputs.references].map(async (asset) => {
        if (!('fileName' in asset)) throw new Error('The ZIP must contain a file for each saved edit input');
        return readZipFile(zip, asset.fileName).async('base64');
    }));
    expect(inputs).toEqual(edits[0].images);
    await page.getByRole('button', { name: /^Open image:/ }).first().click();
    await imageDetails(page).getByRole('button', { name: 'Load in Editor', exact: true }).click();
    await expect(page.getByLabel('AI transformation prompt', { exact: true })).toHaveValue(prompt);
    await transform.click();
    await expect.poll(() => edits.length).toBe(2);
    await expect(page.getByLabel('AI transformation prompt', { exact: true })).toHaveValue('');
    await expect(page.locator('.layer-name > span').filter({ hasText: /^AI result$/ })).toHaveCount(2);
    expect(edits).toEqual([edits[0], edits[0]]);
    expect(unexpected).toEqual([]);
    await attachRequests(testInfo, edits);
});

test('Qwen decomposition rejects incomplete jobs and preserves movable RGBA layers across undo and Archive reopen', async ({ context, page, baseURL }, testInfo) => {
    const unexpected = await routeLocalDiscovery(context, baseURL);
    const { width, height } = { width: 96, height: 64 };
    const pngWidth = 384;
    const pngHeight = 256;
    await configureImageServer(page);
    const source = await makePng(page, { width, height, color: '#203020' });
    const reconstruction = await makePng(page, { width: pngWidth, height: pngHeight, color: '#ffffff' });
    const red = await makePng(page, { width: pngWidth, height: pngHeight, color: '#b02020', half: 'left' });
    const blue = await makePng(page, { width: pngWidth, height: pngHeight, color: '#0040df', half: 'right' });
    let responseImages = [reconstruction, red];
    const jobs = await runNativeFixture(context, QWEN_IMAGE_LAYERED_IMAGE_MODEL, () => responseImages.map((b64_json) => ({ b64_json })));
    const name = 'Non-square Qwen source';
    await openEditorWithGeneratedSource(page, context, name, source);
    const layers = page.locator('.layer-name > span');
    await expect(layers).toHaveText(['Base']);
    await page.getByText('Qwen-Image-Layered', { exact: true }).click();
    await page.getByRole('combobox', { name: 'Decomposition target', exact: true }).selectOption({ label: 'Visible composition' });
    await page.getByRole('combobox', { name: 'Layer count', exact: true }).selectOption('2');
    const decompose = page.getByRole('button', { name: 'Decompose into layers', exact: true });
    const undo = page.getByRole('button', { name: 'Undo', exact: true });
    await decompose.click();
    await expect(page.getByRole('alert')).toContainText('returned an incomplete layer sequence');
    await expect(layers).toHaveText(['Base']);
    await expect(undo).toBeDisabled();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
        width: pngWidth, height: pngHeight, qwen_image_layers: 2, batch_count: 1, output_format: 'png',
        ref_images: [pngUrl(source)],
    });
    responseImages = [reconstruction, red, blue];
    expect(jobs[0]).not.toHaveProperty('sample_params.sample_steps');
    await page.getByRole('button', { name: 'Recommended: 6' }).click();
    await page.getByRole('spinbutton', { name: 'Steps', exact: true }).fill('4');
    await decompose.click();
    const expectDecomposition = async () => {
        await expect(layers).toHaveText(['Decomposed layer 2', 'Decomposed layer 1', 'Base']);
        await expect(page.getByRole('button', { name: 'Show Base', exact: true })).toBeVisible();
    };
    await expectDecomposition();
    expect(jobs[1]).toMatchObject({ sample_params: { sample_steps: 4, flow_shift: 1, guidance: { txt_cfg: 2.5 } } });
    await undo.click();
    await expect(layers).toHaveText(['Base']);
    await expect(page.getByRole('button', { name: 'Hide Base', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await expectDecomposition();

    await page.getByRole('button', { name: 'Decomposed layer 2 100%', exact: true }).click();
    await page.keyboard.press('Shift+ArrowRight');
    await page.getByRole('button', { name: 'Hide Decomposed layer 2', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Show Decomposed layer 2', exact: true })).toBeVisible();
    await undo.click();
    await expect(page.getByRole('button', { name: 'Hide Decomposed layer 2', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Save as copy', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
    await page.reload();
    const { manifest, zip } = await downloadArchive(page, testInfo);
    const stack = manifest.images.find(({ layerStack }) => layerStack)?.layerStack;
    expect(stack).toMatchObject({
        canvasWidth: width, canvasHeight: height,
        layers: [
            { name: 'Base', visible: false },
            { name: 'Decomposed layer 1', visible: true, x: 0, y: 0, width, height },
            { name: 'Decomposed layer 2', visible: true, x: 10, y: 0, width, height },
        ],
    });
    if (!stack) throw new Error('The Archive ZIP is missing its decomposed layer stack');
    const layerAssets = stack.layers.map((layer) => {
        if (!('assetFileName' in layer)) throw new Error('Expected a raster layer asset in the decomposed stack');
        return readZipFile(zip, layer.assetFileName).async('base64');
    });
    expect(await Promise.all(layerAssets)).toEqual([source, red, blue]);
    const images = page.getByRole('button', { name: `Open image: ${name}`, exact: true });
    await expect(images).toHaveCount(2);
    await images.first().click();
    const flattened = imageDetails(page).locator('img.modal-image');
    await expect(flattened).toHaveJSProperty('naturalWidth', width);
    await expect(flattened).toHaveJSProperty('naturalHeight', height);
    const pixels = await flattened.evaluate((image) => {
        if (!(image instanceof HTMLImageElement)) throw new Error('Expected the flattened Archive image');
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const drawing = canvas.getContext('2d');
        if (!drawing) throw new Error('Canvas unavailable');
        drawing.drawImage(image, 0, 0);
        return [32, 52, 72].map((x) => Array.from(drawing.getImageData(x, 32, 1, 1).data));
    });
    expect(pixels).toEqual([[176, 32, 32, 255], [0, 0, 0, 0], [0, 64, 223, 255]]);
    await imageDetails(page).getByRole('button', { name: 'Edit', exact: true }).click();
    await expectDecomposition();
    expect(jobs).toHaveLength(2);
    expect(unexpected).toEqual([]);
    await attachRequests(testInfo, { jobs, pixels });
    await page.screenshot({ path: testInfo.outputPath('reopened-decomposition.png') });
});

persistentTest('live Z-Image generates a bilingual sign, replays its saved run and completes local Autopilot', async ({ context, page, baseURL }, testInfo) => {
    const imageUrl = process.env.AURA_E2E_Z_IMAGE_URL;
    const visionUrl = process.env.AURA_E2E_LOCAL_VISION_URL;
    if (!imageUrl || !visionUrl) {
        test.skip(true, 'Set AURA_E2E_Z_IMAGE_URL and AURA_E2E_LOCAL_VISION_URL to isolated loopback runtimes.');
        return;
    }

    const providerTimeout = 480_000;
    test.setTimeout(4 * providerTimeout + 60_000);
    for (const [name, value] of [['AURA_E2E_Z_IMAGE_URL', imageUrl], ['AURA_E2E_LOCAL_VISION_URL', visionUrl]]) {
        const url = new URL(value);
        if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.origin !== value) {
            throw new Error(`${name} must be the HTTP origin of an isolated runtime on 127.0.0.1.`);
        }
    }
    const blocked: string[] = [];
    const allowed = new Set([baseURL, imageUrl, visionUrl]);
    await context.route('**/*', (route) => {
        const request = route.request();
        const { origin } = new URL(request.url());
        if (allowed.has(origin)) return route.continue();
        if (origin !== 'https://fonts.googleapis.com' || request.resourceType() !== 'stylesheet') blocked.push(request.url());
        return route.abort();
    });

    const alias = 'aura-validation-vision';
    const model = Z_IMAGE_TURBO_IMAGE_MODEL;
    const settings = await configureImageServer(page, imageUrl);
    await settings.getByRole('button', { name: 'Test connection', exact: true }).click();
    await settings.getByLabel('Check model capabilities', { exact: true }).selectOption(model);
    await expect(settings.getByText(/^Weights ready/)).toBeVisible();
    await expect(settings.getByText('Generation', { exact: true })).toBeVisible();
    await page.getByLabel('Reasoning server URL', { exact: true }).fill(visionUrl);
    await page.getByLabel('Local model ID', { exact: true }).fill(alias);
    await page.getByRole('button', { name: 'Save local reasoning', exact: true }).click();
    await openView(page, 'Generate');
    await page.getByLabel('Image model', { exact: true }).selectOption(model);

    const imageEndpoint = `${imageUrl}/v1/images/generations`;
    const visionEndpoint = `${visionUrl}/v1/chat/completions`;
    const prompt = 'Straight-on photograph of one black enamel shop sign on a white wall. The sign has exactly two centered lines of large plain white lettering: "OPEN" on the top line, and "開門" on the bottom line. Clean letter shapes, ample spacing, no other writing or objects.';
    const generated = page.getByRole('img', { name: 'Generated result', exact: true });
    const generate = page.getByRole('button', { name: 'Generate image', exact: true });
    const imageRequest = { model, size: '1024x1024', n: 1, prompt: expect.stringContaining(prompt) };
    const captureImage = async (phase: 'generation' | 'replay' | 'autopilot', trigger: () => Promise<void>) => {
        const started = performance.now();
        const [response] = await Promise.all([
            page.waitForResponse((response) => response.url() === imageEndpoint && response.request().method() === 'POST', { timeout: providerTimeout }),
            trigger(),
        ]);
        await response.finished();
        const elapsedMs = Math.round(performance.now() - started);
        expect(response.status(), `Z-Image ${phase}`).toBe(200);
        expect(await response.request().headerValue('authorization')).toBeNull();
        const requestBody: unknown = response.request().postDataJSON();
        const pngPrefix = 'data:image/png;base64,';
        if (phase === 'autopilot') {
            await expect(page.getByText('Best Autopilot Result: iteration 1', { exact: true })).toBeVisible({ timeout: providerTimeout });
        }
        await expect(generated).toHaveJSProperty('naturalWidth', 1024, { timeout: providerTimeout });
        await expect(generated).toHaveJSProperty('naturalHeight', 1024);
        const source = await generated.getAttribute('src');
        if (!source?.startsWith(pngPrefix)) throw new Error('Z-Image did not display a PNG result.');
        const png = source.slice(pngPrefix.length);
        expect(await response.json()).toMatchObject({ data: [{ b64_json: png }] });
        await Promise.all([
            writeFile(testInfo.outputPath(`${phase}.png`), Buffer.from(png, 'base64')),
            writeFile(testInfo.outputPath(`${phase}-request.json`), JSON.stringify({ endpoint: imageEndpoint, elapsedMs, requestBody }, null, 2)),
        ]);
        return requestBody;
    };

    await page.getByLabel('Prompt', { exact: true }).fill(prompt);
    expect(await captureImage('generation', () => generate.click())).toMatchObject(imageRequest);
    await saveResult(page);
    await openView(page, 'Archive');
    await page.reload();
    const { manifest } = await downloadArchive(page, testInfo);
    const run = manifest.images[0]?.actualParameters?.localRun;
    expect(run).toMatchObject({ model, originalPrompt: prompt, effectiveCaption: prompt, actual: { width: 1024, height: 1024 } });
    const seed = run?.seed ?? run?.options.seed;
    expect(seed).toEqual(expect.any(Number));
    await page.getByRole('button', { name: `Open image: ${prompt}`, exact: true }).click();
    await imageDetails(page).getByRole('button', { name: 'Load in Generate', exact: true }).click();
    await expect(page.getByLabel('Prompt', { exact: true })).toHaveValue(prompt);
    expect(await captureImage('replay', () => generate.click())).toMatchObject({
        ...imageRequest, prompt: `${prompt} <sd_cpp_extra_args>${JSON.stringify({ seed })}</sd_cpp_extra_args>`,
    });
    await saveResult(page);

    await page.getByRole('button', { name: 'Autopilot', exact: true }).click();
    await page.getByLabel('Reasoning model', { exact: true }).selectOption({ label: 'Local vision model' });
    await page.getByLabel('Max iterations', { exact: true }).fill('1');
    await page.getByLabel('Goal', { exact: true }).fill('Verify that the square sign shows OPEN above 開門 in legible white letters.');
    await page.getByLabel('Starting prompt', { exact: true }).fill(prompt);
    const [evaluation, autopilotRequest] = await Promise.all([
        page.waitForResponse((response) => response.url() === visionEndpoint && response.request().method() === 'POST', { timeout: 2 * providerTimeout }),
        captureImage('autopilot', async () => {
            await page.getByRole('button', { name: 'Run Autopilot', exact: true }).click();
            await page.getByRole('button', { name: 'Confirm Run', exact: true }).click();
        }),
    ]);
    expect(autopilotRequest).toMatchObject(imageRequest);
    expect(evaluation.status()).toBe(200);
    expect(await evaluation.request().headerValue('authorization')).toBeNull();
    const requestBody: unknown = evaluation.request().postDataJSON();
    expect(requestBody).toMatchObject({ model: alias, response_format: { type: 'json_schema' } });
    await writeFile(testInfo.outputPath('autopilot-evaluation.json'), JSON.stringify({
        endpoint: visionEndpoint, requestBody, response: await evaluation.json(),
    }, null, 2));
    expect(blocked).toEqual([]);
});
