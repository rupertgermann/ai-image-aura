import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { observeArchiveReads } from '../scripts/archive-read-probe';

const fixture = await readFile(new URL('./fixtures/four-colors.png', import.meta.url));

for (const favorite of [true, false]) {
    test(`Editor overwrite keeps a favorite ${favorite ? 'added' : 'removed'} in Archive while the draft is open`, async ({ page, context, baseURL }, testInfo) => {
        await context.route('**/*', (route) => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
        await page.goto('/');
        await page.evaluate(async ({ url, initialFavorite }) => {
            const path = '/src/archive/ArchiveStore.ts';
            const { archiveStore }: typeof import('../src/archive/ArchiveStore') = await import(path);
            await archiveStore.save({
                url, favorite: initialFavorite, prompt: 'Color study', quality: 'high',
                aspectRatio: '128x128', background: 'auto', width: 128, height: 128,
            });
        }, { url: `data:image/png;base64,${fixture.toString('base64')}`, initialFavorite: !favorite });
        await page.addInitScript(observeArchiveReads);
        await page.reload();

        const navigation = page.getByRole('navigation', { name: 'Main navigation' });
        const archive = navigation.getByRole('button', { name: 'Archive', exact: true });
        const open = page.getByRole('button', { name: 'Open image: Color study' });
        const details = page.getByRole('dialog', { name: 'Image details' });
        const toggle = page.getByRole('button', { name: /^(Add to|Remove from) favorites$/ });
        const filter = page.getByRole('button', { name: 'Favorites', exact: true });
        await archive.click();
        await open.click();
        await details.getByRole('button', { name: 'Edit', exact: true }).click();
        await page.getByRole('slider', { name: 'Brightness', exact: true }).fill('150');
        await archive.click();
        await expect(open.getByRole('img')).toHaveJSProperty('naturalWidth', 128);
        await page.evaluate(() => { window.archiveReads.length = 0; });
        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-pressed', String(favorite));
        expect(await page.evaluate(() => window.archiveReads)).toEqual([]);

        await navigation.getByRole('button', { name: 'Editor', exact: true }).click();
        await page.getByRole('button', { name: 'Save changes', exact: true }).click();
        const checkCardAndDetails = async () => {
            await expect(toggle).toHaveAttribute('aria-pressed', String(favorite));
            await open.click();
            await expect(details.getByRole('button', { name: /^Favorite(d)?$/ })).toHaveAttribute('aria-pressed', String(favorite));
            await details.getByRole('button', { name: 'Close image details' }).click();
        };
        const checkFilteredArchive = async () => {
            await expect(filter).toHaveAttribute('aria-pressed', 'true');
            await expect(page.getByText(favorite ? '1 of 1 image' : '0 of 1 image', { exact: true })).toBeVisible();
            await expect(open).toHaveCount(favorite ? 1 : 0);
        };
        await checkCardAndDetails();
        await filter.click();
        await checkFilteredArchive();
        await page.reload();
        await checkFilteredArchive();
        await page.screenshot({ path: testInfo.outputPath('filtered-archive.png') });
        await filter.click();
        await checkCardAndDetails();
    });
}
