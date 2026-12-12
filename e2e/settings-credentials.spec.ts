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

function blockCredentialChanges({ key, ignoreWrites }: { key: string; ignoreWrites?: boolean }) {
    const { setItem, removeItem } = Storage.prototype;
    Storage.prototype.setItem = function (name, value) {
        if (name === key && ignoreWrites) return;
        if (name === key) throw new Error(`Write denied for ${value}`);
        setItem.call(this, name, value);
    };
    Storage.prototype.removeItem = function (name) {
        if (name === key) throw new Error(`Removal denied for ${this.getItem(name)}`);
        removeItem.call(this, name);
    };
}

for (const [title, storageKey] of [
    ['OpenAI API Key', 'aura_openapi_key'],
    ['Google (Gemini) API Key', 'aura_google_api_key'],
]) {
    test(`${title} reports blocked saves and removals and allows retry`, async ({ page }, testInfo) => {
        const key = 'synthetic-private-value';
        const leaks: string[] = [];
        page.on('console', message => { if (message.text().includes(key)) leaks.push('console'); });
        page.on('pageerror', error => { if (error.message.includes(key)) leaks.push('page error'); });
        await page.goto('/');
        await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Settings', exact: true }).click();
        const input = page.getByLabel(title, { exact: true });
        const section = page.locator('section').filter({ has: input });
        const configured = section.getByText('Configured', { exact: true });
        const alert = section.getByRole('alert');

        for (const [action, before, after] of [['Save key', '', key], ['Remove key', key, '']]) {
            const button = section.getByRole('button', { name: action, exact: true });
            await page.evaluate(blockCredentialChanges, { key: storageKey });
            await input.fill(after);
            await button.click();
            await expect(alert).toContainText(/try again/i);
            await expect(alert).not.toContainText(key);
            await expect(configured).toHaveCount(before ? 1 : 0);
            await expect(button).toBeEnabled();
            await expect(section.getByText('Key saved on this device.')).toHaveCount(0);
            expect(leaks).toEqual([]);
            await section.screenshot({ path: testInfo.outputPath(`blocked-${action}.png`) });

            await page.reload();
            await expect(input).toHaveValue(before);
            await input.fill(after);
            await button.click();
            await expect(section.getByRole('button', { name: 'Saved', exact: true })).toBeVisible();
            await expect(configured).toHaveCount(after ? 1 : 0);
            await page.reload();
            await expect(input).toHaveValue(after);
        }
    });
}

for (const [blockedKey, action, draft] of [
    ['openai_api_key', 'Remove key', ''],
    ['aura_openapi_key', 'Save key', 'synthetic-new-key'],
]) {
    test(`OpenAI preserves the legacy key if migration and ${action} fail`, async ({ page }, testInfo) => {
        await page.goto('/');
        await page.evaluate(() => localStorage.setItem('openai_api_key', 'synthetic-legacy-key'));
        const block = await page.addInitScript(blockCredentialChanges, { key: blockedKey, ignoreWrites: true });
        await page.reload();
        await block.dispose();

        await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Settings', exact: true }).click();
        const input = page.getByLabel('OpenAI API Key', { exact: true });
        const section = page.locator('section').filter({ has: input });
        const button = section.getByRole('button', { name: action, exact: true });
        await expect(input).toHaveValue('synthetic-legacy-key');
        await input.fill(draft);
        await button.click();
        await expect(section.getByRole('alert')).toContainText(/try again/i);
        await expect(section.getByText('Configured', { exact: true })).toBeVisible();

        await page.reload();
        await expect(input).toHaveValue('synthetic-legacy-key');
        await input.fill(draft);
        await button.click();
        await page.reload();
        await expect(input).toHaveValue(draft);
        await section.screenshot({ path: testInfo.outputPath('migration-retry.png') });
    });
}
