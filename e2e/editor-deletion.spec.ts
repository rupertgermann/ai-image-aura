import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { blockExternalRequests } from './fixtures/isolatedRoutes';

const imageUrl = `data:image/png;base64,${readFileSync(new URL('./fixtures/four-colors.png', import.meta.url)).toString('base64')}`;

test.beforeEach(async ({ page, context, baseURL }) => {
    await blockExternalRequests(context, baseURL);
    await page.goto('/');
    await page.evaluate(async url => {
        const archivePath = '/src/archive/ArchiveStore.ts';
        const lineagePath = '/src/lineage/LineageStore.ts';
        const { archiveStore }: typeof import('../src/archive/ArchiveStore') = await import(archivePath);
        const { lineageStore }: typeof import('../src/lineage/LineageStore') = await import(lineagePath);
        for (const id of ['A', 'B']) {
            await archiveStore.save({ id, url, prompt: `Study ${id}`, quality: 'high', aspectRatio: '128x128', background: 'auto', width: 128, height: 128 });
        }
        await lineageStore.save({ id: 'edit-A', archiveImageId: 'A', parentStepId: null, stepType: 'ai-edit', timestamp: '2026-10-24', metadata: { aiEditPrompt: 'Moonlight' } });
    }, imageUrl);
    await page.reload();
    await navigate(page, 'Archive');
});

function navigate(page: Page, name: 'Editor' | 'Archive') {
    return page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name, exact: true }).click();
}

async function editBoth(page: Page) {
    await page.getByRole('button', { name: 'Open image: Study B' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('slider', { name: 'Brightness', exact: true }).fill('150');
    await navigate(page, 'Archive');
    await page.getByRole('button', { name: 'Open image: Study A' }).click();
    await page.getByRole('button', { name: 'Load in Editor' }).click();
    await page.getByRole('button', { name: 'B&W' }).click();
    await expect(page.getByRole('button', { name: 'Save changes' })).toBeEnabled();
    await navigate(page, 'Archive');
    await page.evaluate(() => localStorage.setItem('editor_A_draft', 'legacy'));
    await expect.poll(() => editorStorage(page)).toEqual({
        drafts: ['editor_A_draft', 'editor_B_draft'], legacy: 'legacy', imageId: 'A', lineage: { archiveImageId: 'A', stepId: 'edit-A' },
    });
}

function editorStorage(page: Page) {
    return page.evaluate(async () => {
        const path = '/src/services/StorageService.ts';
        const { storage }: typeof import('../src/services/StorageService') = await import(path);
        const keys = await storage.listKeys();
        return {
            drafts: keys.filter(key => key.startsWith('editor_') && key.endsWith('_draft')).sort(),
            legacy: localStorage.getItem('editor_A_draft'),
            imageId: JSON.parse(localStorage.getItem('editor_image_id') ?? 'null'),
            lineage: JSON.parse(localStorage.getItem('editor_lineage_source') ?? 'null'),
        };
    });
}

async function deleteStudyA(page: Page) {
    await page.getByRole('button', { name: 'Open image: Study A' }).click();
    await page.getByRole('button', { name: 'Delete Permanently' }).click();
    await page.getByRole('button', { name: 'Delete image', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Open image: Study A' })).toHaveCount(0);
}

test('permanently deleting the open image clears its Editor session and keeps the other dirty draft', async ({ page }, testInfo) => {
    await editBoth(page);
    await deleteStudyA(page);
    await navigate(page, 'Editor');
    await expect(page.getByRole('button', { name: 'Open Archive' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button', { name: 'Open Archive' })).toBeVisible();
    await expect.poll(() => editorStorage(page)).toEqual({ drafts: ['editor_B_draft'], legacy: null, imageId: null, lineage: null });
    await navigate(page, 'Archive');
    await expect(page.getByText('1 of 1 image', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Open image: Study B' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.getByRole('slider', { name: 'Brightness', exact: true })).toHaveValue('150');
    await page.screenshot({ path: testInfo.outputPath('surviving-draft.png') });
});

test('a stale Editor can save a copy but cannot overwrite an image deleted in another tab', async ({ page, context }, testInfo) => {
    await page.getByRole('button', { name: 'Open image: Study A' }).click();
    await page.getByRole('button', { name: 'Load in Editor' }).click();
    await page.getByRole('button', { name: 'B&W' }).click();
    const save = page.getByRole('button', { name: 'Save changes' });
    await expect(save).toBeEnabled();

    const second = await context.newPage();
    await second.goto('/');
    await navigate(second, 'Archive');
    await deleteStudyA(second);
    await expect(second.getByText('Image deleted permanently')).toBeVisible();

    await save.click();
    await expect(page.getByRole('alert')).toContainText('Save as copy');
    await page.screenshot({ path: testInfo.outputPath('stale-editor.png') });
    await page.getByRole('button', { name: 'Save as copy' }).click();
    await expect(page.getByText('Image saved as a copy')).toBeVisible();
    await expect(page.getByText('2 of 2 images', { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByText('2 of 2 images', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open image: Study A' })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Open image: Study B' })).toBeVisible();
});

test('bulk deletion keeps the failed image selected and preserves its active draft', async ({ page }, testInfo) => {
    await editBoth(page);
    await page.evaluate(() => {
        const remove = IDBObjectStore.prototype.delete;
        IDBObjectStore.prototype.delete = function (key) {
            if (key === 'img_A') throw new Error('Cannot remove Study A');
            return remove.call(this, key);
        };
    });
    for (const id of ['A', 'B']) {
        await page.getByRole('button', { name: `Select image: Study ${id}`, exact: true }).click();
    }
    await page.getByRole('button', { name: 'Delete selected', exact: true }).click();
    await page.getByRole('button', { name: 'Delete 2 images', exact: true }).click();
    await expect.poll(() => editorStorage(page)).toEqual({
        drafts: ['editor_A_draft'], legacy: 'legacy', imageId: 'A', lineage: { archiveImageId: 'A', stepId: 'edit-A' },
    });
    await expect(page.getByRole('button', { name: 'Deselect image: Study A' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open image: Study B' })).toHaveCount(0);
    await navigate(page, 'Editor');
    await expect(page.getByRole('button', { name: 'Save changes' })).toBeEnabled();
    await page.reload();
    await expect(page.getByRole('button', { name: 'Save changes' })).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath('failed-deletion-draft.png') });
});

declare global {
    interface Window {
        finishImageWrite?: () => void;
    }
}

// Delay a single IndexedDB write without blocking another tab's transactions.
async function holdImageWrite(page: Page) {
    await page.evaluate(() => {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (value, key) {
            if (key !== 'img_A') return put.call(this, value, key);
            IDBObjectStore.prototype.put = put;
            const { name, transaction } = this;
            transaction.addEventListener('complete', event => {
                event.stopImmediatePropagation();
                window.finishImageWrite = () => {
                    const delayed = transaction.db.transaction(name, 'readwrite');
                    delayed.objectStore(name).put(value, key);
                    delayed.oncomplete = () => transaction.dispatchEvent(new Event('complete'));
                };
            }, { once: true });
            return this.get(key);
        };
    });
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.waitForFunction(() => !!window.finishImageWrite);
}

for (const action of ['delete', 'favorite']) {
    test(`a second tab can ${action} an image during an Editor overwrite without losing its change`, async ({ page, context }, testInfo) => {
        await page.getByRole('button', { name: 'Open image: Study A' }).click();
        await page.getByRole('button', { name: 'Load in Editor' }).click();
        await page.getByRole('button', { name: 'B&W' }).click();
        const second = await context.newPage();
        await second.goto('/');
        await navigate(second, 'Archive');
        const open = second.getByRole('button', { name: 'Open image: Study A' });
        const card = second.getByRole('article').filter({ has: open });
        await expect(open).toBeVisible();
        await holdImageWrite(page);
        if (action === 'delete') {
            await open.click();
            await second.getByRole('button', { name: 'Delete Permanently' }).click();
            await second.getByRole('button', { name: 'Delete image', exact: true }).click();
        } else {
            await card.getByRole('button', { name: 'Add to favorites' }).click();
        }

        // Release the write once the second operation has either finished or queued.
        const notice = second.getByText(action === 'delete' ? 'Image deleted permanently' : 'Added to favorites');
        await expect.poll(async () => await notice.isVisible()
            || await second.evaluate(async () => !!(await navigator.locks.query()).pending?.length)).toBe(true);
        await page.evaluate(() => window.finishImageWrite!());
        await expect(notice).toBeVisible();
        await expect(page.getByText('Changes saved')).toBeVisible();
        await second.reload();
        await expect(second.getByRole('button', { name: 'Open image: Study B' })).toBeVisible();
        if (action === 'delete') await expect(open).toHaveCount(0);
        else await expect(card.getByRole('button', { name: 'Remove from favorites' })).toBeVisible();
        await second.screenshot({ path: testInfo.outputPath(`concurrent-${action}.png`) });
    });
}
