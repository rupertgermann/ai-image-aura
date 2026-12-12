import { expect, test } from '@playwright/test';

test('malformed provider keys leave Archive and Settings accessible and can be replaced', async ({ context, page, baseURL }, testInfo) => {
    await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
    const seed = await page.addInitScript(() => {
        localStorage.setItem('aura_openapi_key', JSON.stringify({ key: 'invalid' }));
        localStorage.setItem('aura_google_api_key', JSON.stringify(['invalid']));
    });
    await page.goto('/');
    await seed.dispose();
    const navigation = page.getByRole('navigation', { name: 'Main navigation' });
    await expect(navigation).toBeVisible();
    await navigation.getByRole('button', { name: 'Archive', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
    await navigation.getByRole('button', { name: 'Settings', exact: true }).click();

    const replacements = [
        { title: 'OpenAI API Key', key: 'synthetic-openai-key' },
        { title: 'Google (Gemini) API Key', key: 'synthetic-google-key' },
    ];
    for (const { title, key } of replacements) {
        const input = page.getByLabel(title, { exact: true });
        await expect(input).toHaveValue('');
        await input.fill(`  ${key}  `);
        await page.locator('section').filter({ has: input }).getByRole('button', { name: 'Save key' }).click();
    }

    await page.reload();
    for (const { title, key } of replacements) {
        await expect(page.getByLabel(title, { exact: true })).toHaveValue(key);
    }
    await page.screenshot({ path: testInfo.outputPath('replaced-provider-keys.png'), fullPage: true });
});
