import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import packageJson from '../package.json' with { type: 'json' };
import { OPENAI_IMAGE_MODEL } from '../src/utils/openaiModels';

const viewport = { width: 430, height: 932 };
const { version } = packageJson;

test.use({ viewport, colorScheme: 'dark', reducedMotion: 'reduce' });

test.beforeEach(async ({ context, baseURL, page }) => {
    await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
    await page.goto('/');
});

test('mobile navigation aligns its icons and Settings ends with project links', async ({ page }, testInfo) => {
    const icons = page.locator('.sidebar .nav-item svg');
    await expect(icons).toHaveCount(5);
    const tops = await icons.evaluateAll(elements => elements.map(icon => icon.getBoundingClientRect().top));
    expect.soft(Math.max(...tops) - Math.min(...tops)).toBeLessThan(1);

    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Settings' }).click();
    const about = page.locator('.settings-container section').last();
    await expect(about.getByRole('heading', { name: 'About', exact: true })).toBeVisible();
    const repository = 'https://github.com/rupertgermann/ai-image-aura';
    for (const [name, url] of [
        [`Release v${version}`, `${repository}/releases/tag/v${version}`],
        ['GitHub', repository],
        ['Patreon', 'https://www.patreon.com/rupertgermann'],
        ['Buy Me a Coffee', 'https://buymeacoffee.com/rupertgermann'],
    ]) {
        await expect(about.getByRole('link', { name, exact: true })).toHaveAttribute('href', url);
    }
    await about.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('mobile-settings-about.png') });
    await page.setViewportSize({ width: 1440, height: 932 });
    await expect(about).toBeHidden();
});

test('mobile image details fills the viewport and can be closed', async ({ page }, testInfo) => {
    const prompt = 'Four vivid colored squares';
    const fixture = await readFile(new URL('./fixtures/four-colors.png', import.meta.url));
    await page.evaluate(async ({ prompt, model, base64 }) => {
        const archivePath = '/src/archive/ArchiveStore.ts';
        const { archiveStore } = await import(archivePath);
        await archiveStore.save({
            id: 'mobile-image', prompt, model, url: `data:image/png;base64,${base64}`,
            timestamp: '2026-01-01T00:00:00.000Z', quality: 'high', aspectRatio: '128x128', background: 'auto',
            width: 128, height: 128,
        });
    }, { prompt, model: OPENAI_IMAGE_MODEL, base64: fixture.toString('base64') });
    await page.reload();
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Archive' }).click();
    await page.getByRole('button', { name: `Open image: ${prompt}`, exact: true }).click();
    const details = page.getByRole('dialog', { name: 'Image details', exact: true });
    await expect(details.getByRole('img', { name: prompt, exact: true })).toBeVisible();
    expect(await details.locator('.modal-content').boundingBox()).toEqual({ x: 0, y: 0, ...viewport });
    await page.screenshot({ path: testInfo.outputPath('mobile-image-details.png') });
    await details.getByRole('button', { name: 'Close image details' }).click();
    await expect(details).toBeHidden();
});
