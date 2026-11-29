import { writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { QWEN_IMAGE_2_1_IMAGE_MODEL } from '../src/utils/openaiModels';

test('a saved Local mask replays on its offset selected layer', async ({ page, context, baseURL }, testInfo) => {
    const localOrigin = 'http://127.0.0.1:6123';
    const model = QWEN_IMAGE_2_1_IMAGE_MODEL;
    const geometry = { x: 75, y: 113, width: 128, height: 96, side: 256 };
    const imageName = 'Offset layer mask fixture';
    const prompt = 'Paint the selected region blue';
    const masks: Buffer[] = [];
    await page.goto('/');
    const fixture = await page.evaluate(async ({ geometry, imageName, model, localOrigin }) => {
        const { x, y, width, height, side } = geometry;
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Canvas unavailable');
        const paint = (width: number, height: number, color: string) => {
            canvas.width = width;
            canvas.height = height;
            context.fillStyle = color;
            context.fillRect(0, 0, width, height);
            return canvas.toDataURL();
        };
        const base = paint(side, side, '#008000');
        const decal = paint(width, height, '#e01020');
        const result = paint(width, height, '#2060ff');
        paint(side, side, '#008000');
        context.fillStyle = '#e01020';
        context.fillRect(x, y, width, height);
        const source = canvas.toDataURL();
        const archivePath = '/src/archive/ArchiveStore.ts';
        const { archiveStore } = await import(archivePath);
        localStorage.setItem('aura_local_server_url', JSON.stringify(localOrigin));
        const common = { opacity: 1, blendMode: 'normal', visible: true, rotation: 0 };
        await archiveStore.save({ id: 'offset-layer-fixture', url: source, prompt: imageName, model, timestamp: '2026-01-01T00:00:00Z',
            width: side, height: side, quality: '768', aspectRatio: '1:1', background: 'auto',
            layerStack: { canvasWidth: side, canvasHeight: side, layers: [
                { ...common, id: 'base', name: 'Base', kind: 'base', assetUrl: base, x: 0, y: 0, width: side, height: side, locked: true },
                { ...common, id: 'decal', name: 'Decal', kind: 'uploaded', assetUrl: decal, x, y, width, height, locked: false },
            ] },
        });
        return { source, result };
    }, { geometry, imageName, model, localOrigin });
    await context.route('**/*', async (route) => {
        const request = route.request();
        const { origin, pathname } = new URL(request.url());
        if (origin === baseURL) return route.continue();
        if (origin !== localOrigin) return route.abort();
        const headers = { 'access-control-allow-origin': baseURL ?? '' };
        if (pathname === '/sdcpp/v1/capabilities') {
            return route.fulfill({ headers, json: { features: { init_image: true, mask_image: true } } });
        }
        if (pathname !== '/v1/images/edits') return route.abort();
        const form = await new Response(new Uint8Array(request.postDataBuffer() ?? []), {
            headers: { 'content-type': request.headers()['content-type'] },
        }).formData();
        const mask = form.get('mask');
        expect(form.get('size')).toBe(`${geometry.width}x${geometry.height}`);
        if (!(mask instanceof File)) throw new Error('Local edit was missing its mask');
        masks.push(Buffer.from(await mask.arrayBuffer()));
        return route.fulfill({ headers, json: { data: [{ b64_json: fixture.result.split(',')[1] }] } });
    });

    await page.reload();
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Archive', exact: true }).click();
    const archiveCards = page.getByRole('button', { name: `Open image: ${imageName}`, exact: true });
    const details = page.getByRole('dialog', { name: 'Image details' });
    await archiveCards.first().click();
    await details.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('button', { name: 'Decal 100%', exact: true }).click();
    await page.locator('.ai-edit-section > summary').click();
    await page.getByLabel('AI transformation prompt').fill(prompt);
    await page.getByRole('button', { name: 'Mask', exact: true }).click();
    const canvas = page.getByRole('dialog', { name: 'Transform mask' }).locator('canvas');
    await expect(canvas).toHaveJSProperty('width', geometry.width);
    await expect(canvas).toHaveJSProperty('height', geometry.height);
    await canvas.click();
    const maskUrl = await canvas.evaluate((element) => {
        if (!(element instanceof HTMLCanvasElement)) throw new Error('Expected transform mask canvas');
        return element.toDataURL();
    });
    await page.getByRole('button', { name: 'Apply Mask', exact: true }).click();
    await page.getByRole('button', { name: 'Transform with AI', exact: true }).click();
    await expect(page.getByLabel('AI result name')).toBeVisible();
    await page.getByRole('button', { name: 'Save as copy', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
    await page.reload();
    await expect(archiveCards).toHaveCount(2);
    await archiveCards.first().click();
    const saved = await details.locator('img.modal-image').getAttribute('src');
    if (!saved) throw new Error('Saved Archive image is missing');
    const counts = await page.evaluate(async ({ before, after, maskUrl, geometry }) => {
        const decode = async (url: string) => {
            const bitmap = await createImageBitmap(await (await fetch(url)).blob());
            const canvas = document.createElement('canvas');
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            const context = canvas.getContext('2d');
            if (!context) throw new Error('Canvas unavailable');
            context.drawImage(bitmap, 0, 0);
            bitmap.close();
            return context.getImageData(0, 0, canvas.width, canvas.height).data;
        };
        const [source, result, mask] = await Promise.all([before, after, maskUrl].map(decode));
        const { x, y, width, height, side } = geometry;
        let changedPainted = 0;
        let changedUnpainted = 0;
        for (let row = 0; row < side; row++) {
            for (let col = 0; col < side; col++) {
                const index = 4 * (row * side + col);
                if ([0, 1, 2, 3].every((channel) => source[index + channel] === result[index + channel])) continue;
                const inLayer = row >= y && row < y + height && col >= x && col < x + width;
                if (inLayer && mask[4 * ((row - y) * width + col - x) + 3] > 0) changedPainted++;
                else changedUnpainted++;
            }
        }
        return { changedPainted, changedUnpainted };
    }, { before: fixture.source, after: saved, maskUrl, geometry });
    await writeFile(testInfo.outputPath('selected-layer-mask-pixels.json'), JSON.stringify(counts, null, 2));
    expect(counts.changedUnpainted).toBe(0);
    expect(counts.changedPainted).toBeGreaterThan(0);

    await details.getByRole('button', { name: 'Load in Editor', exact: true }).click();
    await expect(page.getByLabel('AI transformation prompt')).toHaveValue(prompt);
    await page.getByRole('button', { name: 'Edit Mask', exact: true }).click();
    await expect(canvas).toHaveJSProperty('width', geometry.width);
    await expect(canvas).toHaveJSProperty('height', geometry.height);
    await page.getByRole('button', { name: 'Close mask editor', exact: true }).click();
    await page.getByRole('button', { name: 'Transform with AI', exact: true }).click();
    await expect.poll(() => masks.length).toBe(2);
    expect(masks[1].equals(masks[0])).toBe(true);
    await expect(page.getByLabel('AI result name')).toBeVisible();
});
