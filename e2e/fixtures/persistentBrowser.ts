import { test } from '@playwright/test';

// Private Chromium contexts can lose OPFS files during long inference calls.
// An empty userDataDir creates an isolated disk profile removed on close.
export const persistentTest = test.extend({
    context: async ({ playwright, launchOptions, baseURL, viewport, serviceWorkers }, runTest) => {
        const context = await playwright.chromium.launchPersistentContext('', { ...launchOptions, baseURL, viewport, serviceWorkers });
        try {
            await runTest(context);
        } finally {
            await context.close();
        }
    },
});
