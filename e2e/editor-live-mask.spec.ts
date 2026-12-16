import { persistentTest as test } from './fixtures/persistentBrowser';
import { readFile, writeFile } from 'node:fs/promises';
import { expect, type Page, type Response as BrowserResponse } from '@playwright/test';
import { FLUX_2_KLEIN_4B_IMAGE_MODEL, OPENAI_IMAGE_MODEL, QWEN_IMAGE_2_1_IMAGE_MODEL } from '../src/utils/openaiModels';

const localServer = process.env.AURA_E2E_LOCAL_BASE_URL;
const openAiKeyFile = process.env.AURA_E2E_OPENAI_API_KEY_FILE;
const imageName = 'Synthetic painted mask fixture';
const prompt = 'Transform the painted region into vivid purple and blue oil paint with thick swirling brushstrokes.';
const providerTimeout = 480_000;

test.use({ trace: 'off', screenshot: 'off', video: 'off' });

const cases = [
    { provider: 'local', model: QWEN_IMAGE_2_1_IMAGE_MODEL, side: 128 },
    { provider: 'local', model: FLUX_2_KLEIN_4B_IMAGE_MODEL, side: 256 },
    { provider: 'openai', model: OPENAI_IMAGE_MODEL, side: 1024 },
] as const;

function localProxyOrigin(value: string) {
    const url = new URL(value);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || value !== url.origin) {
        throw new Error('AURA_E2E_LOCAL_BASE_URL must be the HTTP origin of an isolated llama-swap on 127.0.0.1.');
    }
    return url.origin;
}

function maskCanvas(page: Page) {
    return page.getByRole('dialog', { name: 'Transform mask' }).locator('canvas');
}

function readPaintedMask(page: Page) {
    return maskCanvas(page).evaluate((canvas) => {
        if (!(canvas instanceof HTMLCanvasElement)) throw new Error('Expected transform mask canvas');
        return canvas.toDataURL();
    });
}

function pngDataUrl(buffer: Buffer) {
    return `data:image/png;base64,${buffer.toString('base64')}`;
}

function pngBytes(dataUrl: string) {
    const prefix = 'data:image/png;base64,';
    if (!dataUrl.startsWith(prefix)) throw new Error('Expected a PNG data URL');
    return Buffer.from(dataUrl.slice(prefix.length), 'base64');
}

async function readEditRequest(response: BrowserResponse) {
    const request = response.request();
    const form = await new Response(new Uint8Array(request.postDataBuffer() ?? []), {
        headers: { 'content-type': request.headers()['content-type'] },
    }).formData();
    const source = form.get('image[]');
    const mask = form.get('mask');
    if (!(source instanceof File) || !(mask instanceof File)) throw new Error('Edit request is missing its source PNG or mask PNG.');
    return {
        model: form.get('model'),
        source: pngDataUrl(Buffer.from(await source.arrayBuffer())),
        mask: pngDataUrl(Buffer.from(await mask.arrayBuffer())),
    };
}

async function comparePixels(page: Page, input: {
    source: string;
    paintedMask: string;
    sentMask: string;
    result: string;
    local: boolean;
}) {
    return page.evaluate(async ({ source, paintedMask, sentMask, result, local }) => {
        const decode = async (url: string) => {
            const bitmap = await createImageBitmap(await (await fetch(url)).blob());
            const canvas = document.createElement('canvas');
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            const context = canvas.getContext('2d');
            if (!context) throw new Error('Canvas unavailable');
            context.drawImage(bitmap, 0, 0);
            bitmap.close();
            return context.getImageData(0, 0, canvas.width, canvas.height);
        };
        const [before, painted, sent, after] = await Promise.all([source, paintedMask, sentMask, result].map(decode));
        if ([painted, sent, after].some(({ width, height }) => width !== before.width || height !== before.height)) {
            throw new Error('The edit source, painted mask, provider mask and rendered result must have matching dimensions.');
        }
        let paintedPixels = 0;
        let changedPainted = 0;
        let changedUnpainted = 0;
        let maskMismatches = 0;
        for (let pixel = 0; pixel < before.data.length; pixel += 4) {
            const coverage = painted.data[pixel + 3];
            const changed = [0, 1, 2, 3].some((channel) => before.data[pixel + channel] !== after.data[pixel + channel]);
            if (coverage > 0) {
                paintedPixels++;
                if (changed) changedPainted++;
            } else if (changed) {
                changedUnpainted++;
            }
            if (local
                ? [0, 1, 2].some((channel) => sent.data[pixel + channel] !== coverage) || sent.data[pixel + 3] !== 255
                : sent.data[pixel + 3] !== 255 - coverage) {
                maskMismatches++;
            }
        }
        return {
            width: before.width, height: before.height, paintedPixels,
            unpaintedPixels: before.width * before.height - paintedPixels, changedPainted, changedUnpainted, maskMismatches,
        };
    }, input);
}

for (const { provider, model, side } of cases) {
    const local = provider === 'local';
    const liveTest = (local ? localServer : openAiKeyFile) ? test : test.skip;
    liveTest(`live ${model} paints, saves and replays an Editor mask`, async ({ page, context, request, baseURL }, testInfo) => {
        test.setTimeout(2 * providerTimeout + 60_000);
        const providerOrigin = local ? localProxyOrigin(localServer ?? '') : 'https://api.openai.com';
        const endpoint = `${providerOrigin}/v1/images/edits`;
        const localReadPaths = ['/v1/models', '/sdcpp/v1/capabilities', `/upstream/${model}/sdcpp/v1/capabilities`];
        const archiveCards = page.getByRole('button', { name: `Open image: ${imageName}`, exact: true });
        const details = page.getByRole('dialog', { name: 'Image details' });
        const editor = page.locator('.editor-container');
        const modelPicker = editor.getByLabel('Image model', { exact: true });

        if (local) {
            const catalog = await request.get(`${providerOrigin}/v1/models`);
            expect(catalog.status()).toBe(200);
            expect(await catalog.json()).toMatchObject({ data: expect.arrayContaining([expect.objectContaining({ id: model, owned_by: 'llama-swap' })]) });
        }
        await context.route('**/*', (route) => {
            const url = new URL(route.request().url());
            const allowedLocalRead = local && url.origin === providerOrigin && localReadPaths.includes(url.pathname);
            return url.origin === baseURL || url.href === endpoint || allowedLocalRead ? route.continue() : route.abort();
        });
        await page.goto('/');
        if (local) {
            await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Settings', exact: true }).click();
            const settings = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Local server (stable-diffusion.cpp)', exact: true }) });
            await settings.getByLabel('Server URL', { exact: true }).fill(providerOrigin);
            await settings.getByRole('button', { name: 'Save', exact: true }).click();
            await expect(settings.getByRole('button', { name: 'Saved', exact: true })).toBeVisible();
        } else {
            const credential = (await readFile(openAiKeyFile ?? '', 'utf8')).trim();
            if (!credential) throw new Error('The OpenAI test credential file is empty.');
            await page.evaluate((key) => localStorage.setItem('aura_openapi_key', JSON.stringify(key)), credential);
        }
        await page.evaluate(async ({ imageName, model, side }) => {
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = side;
            const context = canvas.getContext('2d');
            if (!context) throw new Error('Canvas unavailable');
            const sky = context.createLinearGradient(0, 0, 0, side);
            sky.addColorStop(0, '#8dbbd4');
            sky.addColorStop(1, '#f2dca8');
            context.fillStyle = sky;
            context.fillRect(0, 0, side, side);
            context.fillStyle = '#315936';
            context.fillRect(0, 0.62 * side, side, 0.38 * side);
            context.fillStyle = '#bf331d';
            context.beginPath();
            context.arc(0.4 * side, 0.47 * side, 0.17 * side, 0, 2 * Math.PI);
            context.fill();
            const archivePath = '/src/archive/ArchiveStore.ts';
            const { archiveStore } = await import(archivePath);
            await archiveStore.save({ id: 'live-mask-fixture', url: canvas.toDataURL(), prompt: imageName, model,
                timestamp: '2026-01-01T00:00:00Z', width: side, height: side, quality: 'medium', aspectRatio: `${side}x${side}`, background: 'auto' });
        }, { imageName, model, side });
        await page.reload();
        await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Archive', exact: true }).click();
        await archiveCards.first().click();
        await details.getByRole('button', { name: 'Edit', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Save as copy', exact: true })).toBeEnabled();
        await page.locator('.ai-edit-section > summary').click();
        await modelPicker.selectOption(model);
        await page.getByLabel('AI transformation prompt').fill(prompt);
        await page.getByRole('button', { name: 'Mask', exact: true }).click();
        const canvas = maskCanvas(page);
        await expect(canvas).toHaveJSProperty('width', side);
        await page.getByRole('dialog', { name: 'Transform mask' }).getByRole('slider', { name: /^Size/ }).fill(String(Math.min(96, side / 2)));
        const box = await canvas.boundingBox();
        if (!box) throw new Error('Missing mask canvas');
        await page.mouse.move(box.x + 0.28 * box.width, box.y + 0.37 * box.height);
        await page.mouse.down();
        await page.mouse.move(box.x + 0.52 * box.width, box.y + 0.59 * box.height, { steps: 20 });
        await page.mouse.up();
        const paintedMask = await readPaintedMask(page);
        await writeFile(testInfo.outputPath('painted-mask.png'), pngBytes(paintedMask));
        await page.getByRole('button', { name: 'Apply Mask', exact: true }).click();
        await expect(canvas).toBeHidden();

        for (const [index, operation] of ['edit', 'replay'].entries()) {
            const waitForEdit = page.waitForResponse((response) => response.url() === endpoint && response.request().method() === 'POST', { timeout: providerTimeout });
            await page.getByRole('button', { name: 'Transform with AI', exact: true }).click();
            const response = await waitForEdit;
            expect(response.status(), 'The real provider must accept the masked edit').toBe(200);
            const sent = await readEditRequest(response);
            expect(sent.model).toBe(model);
            await expect(page.getByLabel('AI result name', { exact: true })).toBeVisible({ timeout: 30_000 });
            await page.getByRole('button', { name: 'Save as copy', exact: true }).click();
            await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
            await page.reload();
            await expect(archiveCards).toHaveCount(index + 2);
            await archiveCards.first().click();
            const replay = details.locator('.lineage-entry').last().getByRole('button', { name: 'Load in Editor', exact: true });
            await expect(replay).toBeVisible();
            const result = await details.locator('img.modal-image').getAttribute('src');
            if (!result) throw new Error('Saved Archive image is missing');
            const pixels = await comparePixels(page, { source: sent.source, paintedMask, sentMask: sent.mask, result, local });
            await Promise.all([
                writeFile(testInfo.outputPath(`${operation}-source.png`), pngBytes(sent.source)),
                writeFile(testInfo.outputPath(`${operation}-provider-mask.png`), pngBytes(sent.mask)),
                writeFile(testInfo.outputPath(`${operation}-saved.png`), pngBytes(result)),
                writeFile(testInfo.outputPath(`${operation}-pixels.json`), JSON.stringify({ model, provider, ...pixels }, null, 2)),
            ]);
            expect(pixels.maskMismatches).toBe(0);
            expect(pixels.paintedPixels).toBeGreaterThan(0);
            expect(pixels.unpaintedPixels).toBeGreaterThan(0);
            expect(pixels.changedPainted).toBeGreaterThan(0);
            expect(pixels.changedUnpainted).toBe(0);

            if (operation === 'edit') {
                await replay.click();
                await expect(page.getByLabel('AI transformation prompt')).toHaveValue(prompt);
                await expect(modelPicker).toHaveValue(model);
                await page.getByRole('button', { name: 'Edit Mask', exact: true }).click();
                await expect(canvas).toHaveJSProperty('width', side);
                await expect.poll(async () => await readPaintedMask(page) === paintedMask, {
                    message: 'The reopened mask must match the original painted bitmap',
                }).toBe(true);
                await page.getByRole('button', { name: 'Close mask editor', exact: true }).click();
            }
        }
    });
}
