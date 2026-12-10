import { expect, test } from '@playwright/test';

test('local image server errors explain how to recover and retry', async ({ context, page, baseURL }, testInfo) => {
    await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Settings', exact: true }).click();

    const section = page.locator('section').filter({
        has: page.getByRole('heading', { name: 'Local server (stable-diffusion.cpp)', exact: true }),
    });
    const imageOrigin = 'http://127.0.0.1:6123';
    const modelsUrl = `${imageOrigin}/v1/models`;
    const headers = { 'access-control-allow-origin': '*' };
    await section.getByLabel('Server URL', { exact: true }).fill(imageOrigin);
    await section.getByRole('button', { name: 'Save', exact: true }).click();

    const testConnection = section.getByRole('button', { name: 'Test connection', exact: true });
    const error = section.getByRole('alert');
    await page.route(modelsUrl, route => route.abort('connectionrefused'), { times: 1 });
    await testConnection.click();
    await expect(error).toContainText(`Could not reach the local server at ${imageOrigin}.`);
    await expect(error.getByText('scripts/local-image-server.sh serve', { exact: true })).toBeVisible();
    await expect(error).toContainText('select Test connection again.');
    await expect(error.getByRole('link', { name: 'First-time setup and port settings' })).toHaveAttribute(
        'href', 'https://github.com/rupertgermann/ai-image-aura/blob/main/README.md#local-image-server-qwen-image-21--flux2-klein-4b',
    );
    await error.screenshot({ path: testInfo.outputPath('unreachable-server.png') });

    await page.route(modelsUrl, route => route.fulfill({ headers, json: { data: [{ id: 'qwen-image-2.1' }] } }), { times: 1 });
    await testConnection.click();
    await expect(section.getByRole('status')).toContainText('Model IDs: qwen-image-2.1');
    await expect(error).toHaveCount(0);

    await page.route(modelsUrl, route => route.fulfill({ headers, status: 503 }), { times: 1 });
    await testConnection.click();
    await expect(error).toContainText('Local server returned HTTP 503.');
    await expect(error).toContainText('Server URL');
    await expect(error).toContainText('/v1/models');
    await error.screenshot({ path: testInfo.outputPath('http-error.png') });
});
