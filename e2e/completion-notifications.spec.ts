import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

const image = readFileSync(new URL('./fixtures/four-colors.png', import.meta.url));
const generations = 'https://api.openai.com/v1/images/generations';

declare global {
    interface Window {
        notifications: { hidden: boolean; permission: NotificationPermission; fail: boolean; titles: string[] };
    }
}

test.beforeEach(async ({ context, page, baseURL }) => {
    await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
    await page.route(generations, route => route.fulfill({ json: { data: [{ b64_json: image.toString('base64') }] } }));
    await page.route('https://api.openai.com/v1/responses', route => route.fulfill({
        json: { output_text: JSON.stringify({ score: 100, feedback: ['Goal met.'] }) },
    }));

    await page.addInitScript(() => {
        localStorage.setItem('aura_openapi_key', JSON.stringify('synthetic-key'));
        window.notifications = { hidden: false, permission: 'granted', fail: true, titles: [] };
        Object.defineProperty(document, 'hidden', { get: () => window.notifications.hidden });
        Object.defineProperty(window, 'Notification', { value: class {
            static get permission() { return window.notifications.permission; }
            constructor(title: string) {
                window.notifications.titles.push(title);
                if (window.notifications.fail) throw new Error('Notification delivery unavailable');
            }
        } });
    });
    await page.goto('/');
    const navigation = page.getByRole('navigation', { name: 'Main navigation' });
    await navigation.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByLabel('Notify when runs finish in the background').check();
    await navigation.getByRole('button', { name: 'Generate', exact: true }).click();
    await page.getByLabel('Prompt', { exact: true }).fill('Four colorful squares');
});

for (const mode of ['Single Shot', 'Autopilot']) {
    test(`${mode} can save, download and run again when background notifications throw`, async ({ page }, testInfo) => {
        const errors: Error[] = [];
        page.on('pageerror', error => errors.push(error));
        const autopilot = mode === 'Autopilot';
        const title = autopilot ? 'Autopilot' : 'Generation';
        if (autopilot) {
            await page.getByRole('button', { name: mode, exact: true }).click();
            await page.getByLabel('Goal', { exact: true }).fill('Four colorful squares');
        }
        const run = page.getByRole('button', { name: autopilot ? 'Run Autopilot' : 'Generate image', exact: true });
        const runInBackground = async (outcome: string) => {
            await page.evaluate(() => { window.notifications.hidden = true; });
            await run.click();
            if (autopilot) await page.getByRole('button', { name: 'Confirm Run', exact: true }).click();
            await expect.poll(() => page.evaluate(() => window.notifications.titles.at(-1))).toBe(`${title} ${outcome}`);
            await page.evaluate(() => { window.notifications.hidden = false; });
        };

        await runInBackground('complete');
        const save = page.getByRole('button', { name: 'Save to Archive', exact: true });
        await expect(save).toBeEnabled();
        if (autopilot) await expect(page.getByText('Best result selected from iteration 1.')).toBeVisible();
        const download = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Download', exact: true }).click();
        const path = testInfo.outputPath('download.png');
        await (await download).saveAs(path);
        expect(readFileSync(path)).toEqual(image);
        await save.click();
        await expect(page.getByRole('button', { name: 'Saved to Archive', exact: true })).toBeDisabled();

        await page.route(generations, route => route.fulfill({
            status: 429, json: { error: { message: 'Synthetic image quota exceeded' } },
        }));
        await runInBackground('failed');
        await expect(page.getByRole('alert')).toContainText('Synthetic image quota exceeded');
        await page.getByRole('dialog', { name: 'Generate error' }).getByRole('button', { name: 'Close' }).click();
        await expect(run).toBeEnabled();
        expect(errors).toEqual([]);
    });
}

test('completion notifications require a hidden tab and current browser permission', async ({ page }) => {
    for (const [hidden, permission, expected] of [
        [false, 'granted', []],
        [true, 'denied', []],
        [true, 'granted', ['Generation complete']],
    ] as const) {
        await page.evaluate(state => Object.assign(window.notifications, state), { hidden, permission, fail: false });
        await page.getByRole('button', { name: 'Generate image', exact: true }).click();
        await page.getByRole('button', { name: 'Save to Archive', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Saved to Archive', exact: true })).toBeDisabled();
        const titles = await page.evaluate(() => window.notifications.titles);
        expect(titles).toEqual(expected);
    }
});
