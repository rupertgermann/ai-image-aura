import { writeFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { blockExternalRequests } from './fixtures/isolatedRoutes';
import { OPENAI_IMAGE_MODEL } from '../src/utils/openaiModels';

const imageId = 'editor-draft-provenance';
const imagePrompt = 'Artwork with a restored Editor draft';
const firstPrompt = 'Make the artwork red';
const secondPrompt = 'Make the artwork blue';
const model = OPENAI_IMAGE_MODEL;

async function readSavedImage(page: Page) {
    return page.evaluate(async (id) => {
        const archivePath = '/src/archive/ArchiveStore.ts';
        const lineagePath = '/src/lineage/LineageStore.ts';
        const { archiveStore } = await import(archivePath);
        const { lineageStore } = await import(lineagePath);
        return { image: await archiveStore.get(id), steps: await lineageStore.getByArchiveImageId(id) };
    }, imageId);
}

async function applyEdit(page: Page, prompt: string, layerCount: number) {
    await page.getByLabel('AI transformation prompt').fill(prompt);
    await page.getByRole('button', { name: 'Transform with AI', exact: true }).click();
    await expect(page.locator('.layer-name')).toHaveCount(layerCount);
    await expect(page.getByLabel('AI transformation prompt')).toHaveValue('');
    await expect.poll(() => page.evaluate(async (id) => {
        const modulePath = '/src/editor/editorDraftStorage.ts';
        const { loadEditorDraft } = await import(modulePath);
        return (await loadEditorDraft(id))?.layerStack.layers.length;
    }, imageId)).toBe(layerCount);
}

test.beforeEach(async ({ context, page, baseURL }) => {
    await blockExternalRequests(context, baseURL);
    await page.goto('/');
    const results = await page.evaluate(async ({ id, prompt, model }) => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 128;
        const drawing = canvas.getContext('2d');
        if (!drawing) throw new Error('Canvas unavailable');
        const urls = ['rgb(160, 160, 160)', 'rgb(220, 40, 40)', 'rgb(40, 80, 220)', 'rgb(30, 180, 90)'].map((color) => {
            drawing.fillStyle = color;
            drawing.fillRect(0, 0, 128, 128);
            return canvas.toDataURL();
        });
        const archivePath = '/src/archive/ArchiveStore.ts';
        const draftPath = '/src/editor/editorDraftStorage.ts';
        const layersPath = '/src/editor/layers.ts';
        const { archiveStore } = await import(archivePath);
        const { saveEditorDraft } = await import(draftPath);
        const { createEditorDraft } = await import(layersPath);
        const image = await archiveStore.save({
            id, prompt, model, url: urls[0], timestamp: '2026-09-29',
            quality: 'medium', aspectRatio: '128x128', background: 'auto', width: 128, height: 128,
            costLedger: { version: 1, currency: 'USD', items: [{
                id: 'source', kind: 'image-generation', operation: 'image-generation', provider: 'openai', model,
                label: 'Image generation', status: 'calculated', currency: 'USD', amountUsd: 0.0011,
            }] },
        });
        const draft = createEditorDraft(image);
        await saveEditorDraft(id, {
            layerStack: draft.layerStack, adjustments: draft.adjustments, references: draft.references,
            selectedLayerIds: draft.selectedLayerIds, primarySelectedLayerId: draft.primarySelectedLayerId,
        });
        localStorage.setItem('aura_openapi_key', JSON.stringify('synthetic-key-never-sent'));
        return urls.slice(1);
    }, { id: imageId, prompt: imagePrompt, model });
    let edits = 0;
    await page.route('https://api.openai.com/v1/images/edits', (route) => {
        const imageUrl = results[edits++];
        return route.fulfill({ json: {
            data: [{ b64_json: imageUrl.split(',')[1] }],
            usage: edits === 3 ? undefined : {
                input_tokens: 20, input_tokens_details: { text_tokens: 20, image_tokens: 0 }, output_tokens: 20 * edits,
            },
        } });
    });
    await page.reload();
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Archive', exact: true }).click();
    await page.getByRole('button', { name: `Open image: ${imagePrompt}`, exact: true }).click();
    await page.getByRole('dialog', { name: 'Image details' }).getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.locator('.layer-name')).toHaveCount(1);
    await page.locator('.ai-edit-section > summary').click();
    await page.locator('.editor-container').getByLabel('Image model', { exact: true }).selectOption(model);
});

for (const restore of ['reload', 'undo', 'redo'] as const) {
    test(`Save uses the current AI edit facts after ${restore}`, async ({ page }, testInfo) => {
        let maskDataUrl: string | undefined;
        if (restore === 'reload') {
            await page.getByRole('button', { name: 'Mask', exact: true }).click();
            const canvas = page.locator('.transform-mask-canvas');
            await expect(canvas).toBeVisible();
            await canvas.click();
            maskDataUrl = await canvas.evaluate((element) => {
                if (!(element instanceof HTMLCanvasElement)) throw new Error('Expected mask canvas');
                return element.toDataURL();
            });
            await page.getByRole('button', { name: 'Apply Mask', exact: true }).click();
            await expect(page.getByRole('dialog', { name: 'Transform mask' })).toBeHidden();
        }
        await applyEdit(page, firstPrompt, 2);
        if (restore === 'reload') {
            await page.reload();
        } else {
            await applyEdit(page, secondPrompt, 3);
            await page.getByRole('button', { name: 'Undo', exact: true }).click();
            await expect(page.locator('.layer-name')).toHaveCount(2);
            if (restore === 'redo') await page.getByRole('button', { name: 'Redo', exact: true }).click();
        }
        await expect(page.locator('.layer-name')).toHaveCount(restore === 'redo' ? 3 : 2);
        await page.getByRole('button', { name: 'Save changes', exact: true }).click();
        await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
        await page.reload();
        const saved = await readSavedImage(page);
        await writeFile(testInfo.outputPath('saved-editor.json'), JSON.stringify(saved, null, 2));
        await page.getByRole('button', { name: `Open image: ${imagePrompt}`, exact: true }).click();
        await page.screenshot({ path: testInfo.outputPath('saved-lineage.png'), fullPage: true });

        expect(saved.steps).toHaveLength(1);
        const step = saved.steps[0];
        expect(step.stepType).toBe('ai-edit');
        expect(step.metadata.aiEdit).toMatchObject({
            prompt: restore === 'redo' ? secondPrompt : firstPrompt,
            imageModel: { slug: model },
            transformTarget: restore === 'redo'
                ? { mode: 'selected-layers', layerCount: 1, includesBaseLayer: false }
                : { mode: 'whole-composition', layerCount: null, includesBaseLayer: null },
        });
        const firstCharge = {
            kind: 'image-edit', provider: 'openai', model, amountUsd: 0.0007,
            usage: { inputTextTokens: 20, outputImageTokens: 20 },
        };
        const secondCharge = {
            kind: 'image-edit', provider: 'openai', model, amountUsd: 0.0013,
            usage: { inputTextTokens: 20, outputImageTokens: 40 },
        };
        const edits = restore === 'redo' ? [firstCharge, secondCharge] : [firstCharge];
        expect(step.metadata.costLedger.items).toMatchObject(edits);
        expect(saved.image.costLedger.items).toMatchObject([{ id: 'source', amountUsd: 0.0011 }, ...edits]);
        const costs = page.getByRole('dialog', { name: 'Image details' }).locator('.cost-summary-panel');
        await expect(costs.locator('.cost-total-row strong')).toHaveText(restore === 'redo' ? '$0.0031' : '$0.0018');
        await expect(costs.locator('.cost-line-item strong')).toHaveText(restore === 'redo'
            ? ['$0.0011', '$0.0007', '$0.0013'] : ['$0.0011', '$0.0007']);
        await costs.screenshot({ path: testInfo.outputPath('archive-costs.png') });
        if (maskDataUrl) expect(step.metadata.aiEdit.transformMask.dataUrl).toBe(maskDataUrl);
        const pixel = await page.evaluate(async (url) => {
            const image = await createImageBitmap(await (await fetch(url)).blob());
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 128;
            const drawing = canvas.getContext('2d');
            if (!drawing) throw new Error('Canvas unavailable');
            drawing.drawImage(image, 0, 0);
            return Array.from(drawing.getImageData(64, 64, 1, 1).data);
        }, saved.image.url);
        expect(pixel).toEqual(restore === 'redo' ? [40, 80, 220, 255] : [220, 40, 40, 255]);
        await expect(page.locator('.lineage-summary')).toContainText(restore === 'redo' ? secondPrompt : firstPrompt);
    });
}

test('deleting the AI result omits its facts when saving the remaining draft', async ({ page }, testInfo) => {
    await applyEdit(page, firstPrompt, 2);
    await page.getByTitle('Delete selected layers', { exact: true }).click();
    await expect(page.locator('.layer-name')).toHaveCount(1);
    await page.getByRole('slider', { name: 'Brightness', exact: true }).fill('110');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
    const saved = await readSavedImage(page);
    expect(saved.steps).toHaveLength(1);
    expect(saved.steps[0]).toMatchObject({ stepType: 'overwrite', metadata: { aiEdit: null } });
    expect(saved.steps[0].metadata.costLedger).toBeUndefined();
    await writeFile(testInfo.outputPath('deleted-result.json'), JSON.stringify(saved, null, 2));
    await page.screenshot({ path: testInfo.outputPath('deleted-result.png'), fullPage: true });
});

test('copies retain one charge per transform across draft reload and repeated saves', async ({ page }, testInfo) => {
    const duplicate = page.getByTitle('Duplicate selected layers', { exact: true });
    const remove = page.getByTitle('Delete selected layers', { exact: true });
    await applyEdit(page, firstPrompt, 2);
    await duplicate.click();
    await expect(page.locator('.layer-name')).toHaveCount(3);
    await applyEdit(page, secondPrompt, 4);
    await remove.click();
    await expect(page.locator('.layer-name')).toHaveCount(3);

    const lastPrompt = 'Make the artwork green';
    await applyEdit(page, lastPrompt, 4);
    await duplicate.click();
    await expect(page.locator('.layer-name')).toHaveCount(5);
    await page.locator('.layer-name').getByText('AI result', { exact: true }).first().click();
    await remove.click();
    await expect(page.locator('.layer-name')).toHaveCount(4);
    await page.reload();
    await expect(page.locator('.layer-name')).toHaveCount(4);
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
    const saved = await readSavedImage(page);
    await writeFile(testInfo.outputPath('partial-costs.json'), JSON.stringify(saved, null, 2));
    const edits = [
        { kind: 'image-edit', status: 'calculated', amountUsd: 0.0007 },
        { kind: 'image-edit', status: 'unavailable' },
    ];
    expect(saved.image.costLedger.items).toMatchObject([{ id: 'source' }, ...edits]);
    expect(saved.steps).toMatchObject([{
        stepType: 'ai-edit',
        metadata: { aiEdit: { prompt: lastPrompt }, aiResultLayerName: 'AI result copy', costLedger: { items: edits } },
    }]);

    await page.getByRole('button', { name: `Open image: ${imagePrompt}`, exact: true }).click();
    const details = page.getByRole('dialog', { name: 'Image details' });
    await expect(details.locator('.cost-line-item strong')).toHaveText(['$0.0011', '$0.0007', 'Unavailable']);
    await details.locator('.cost-summary-panel').screenshot({ path: testInfo.outputPath('partial-costs.png') });
    await details.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.locator('.layer-name')).toHaveCount(4);
    await page.getByRole('slider', { name: 'Brightness', exact: true }).fill('110');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
    const resaved = await readSavedImage(page);
    await writeFile(testInfo.outputPath('resaved.json'), JSON.stringify(resaved, null, 2));
    expect(resaved.image.costLedger).toEqual(saved.image.costLedger);
    expect(resaved.steps).toHaveLength(2);
    expect(resaved.steps[1].stepType).toBe('overwrite');
    expect(resaved.steps[1].metadata.costLedger).toBeUndefined();
});

test('a newer draft in another tab retains its filter without charging a saved transform twice', async ({ context, page }, testInfo) => {
    await applyEdit(page, firstPrompt, 2);
    const second = await context.newPage();
    await second.goto('/');
    await expect(second.locator('.layer-name')).toHaveCount(2);
    await second.locator('.layer-name').getByText('AI result', { exact: true }).click();
    await second.getByTitle('Duplicate selected layers', { exact: true }).click();
    await expect(second.locator('.layer-name')).toHaveCount(3);
    await second.locator('.layer-name').getByText('AI result', { exact: true }).click();
    await second.getByTitle('Delete selected layers', { exact: true }).click();
    await expect(second.locator('.layer-name')).toHaveCount(2);
    const brightness = second.getByRole('slider', { name: 'Brightness', exact: true });
    await brightness.fill('115');
    await expect.poll(() => second.evaluate(async (id) => {
        const path = '/src/editor/editorDraftStorage.ts';
        const { loadEditorDraft } = await import(path);
        return (await loadEditorDraft(id))?.adjustments.brightness;
    }, imageId)).toBe(115);
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByText('Changes saved', { exact: true })).toBeVisible();

    await second.reload();
    await second.getByRole('button', { name: `Open image: ${imagePrompt}`, exact: true }).click();
    await second.getByRole('dialog').getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(brightness).toHaveValue('115');
    await second.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(second.getByText('Changes saved', { exact: true })).toBeVisible();
    const saved = await readSavedImage(second);
    await writeFile(testInfo.outputPath('shared-draft.json'), JSON.stringify(saved, null, 2));
    expect(saved.image.costLedger.items).toMatchObject([{ id: 'source' }, { amountUsd: 0.0007 }]);
    expect(saved.steps).toMatchObject([{ stepType: 'ai-edit' }, { stepType: 'overwrite' }]);
    expect(saved.steps[1].metadata.costLedger).toBeUndefined();
});

test('invalid saved transform metadata reports a draft error before the next save', async ({ page }, testInfo) => {
    await applyEdit(page, firstPrompt, 2);
    await page.evaluate(async (id) => {
        const path = '/src/editor/editorDraftStorage.ts';
        const { loadEditorDraft, saveEditorDraft } = await import(path);
        const draft = await loadEditorDraft(id);
        draft.pendingAiTransforms[0].aiEditPrompt = 42;
        await saveEditorDraft(id, draft);
    }, imageId);
    await page.reload();
    await expect(page.getByRole('alert')).toContainText('Could not restore your draft');
    await page.screenshot({ path: testInfo.outputPath('draft-warning.png') });
    await page.getByRole('slider', { name: 'Brightness', exact: true }).fill('115');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByText('Changes saved', { exact: true })).toBeVisible();
});

async function failDraftDeletionOnce(page: Page) {
    await page.evaluate((id) => {
        const remove = IDBObjectStore.prototype.delete;
        IDBObjectStore.prototype.delete = function (key) {
            if (key === `editor_${id}_draft`) {
                IDBObjectStore.prototype.delete = remove;
                throw new Error('Draft removal unavailable');
            }
            return remove.call(this, key);
        };
    }, imageId);
}

test('retrying draft cleanup after a saved overwrite preserves history and costs', async ({ page }, testInfo) => {
    await page.getByRole('slider', { name: 'Brightness', exact: true }).fill('130');
    await failDraftDeletionOnce(page);
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
    await expect(page.getByText('Changes saved', { exact: true })).toBeVisible();
    const warning = page.getByRole('alert').filter({ hasText: /draft/i });
    await expect(warning).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('draft-cleanup-warning.png'), animations: 'disabled' });
    const saved = await readSavedImage(page);
    expect(saved.steps).toMatchObject([{ stepType: 'overwrite' }]);

    await warning.getByRole('button', { name: 'Retry cleanup' }).click();
    await expect(warning).toBeHidden();
    await page.reload();
    await page.getByRole('button', { name: `Open image: ${imagePrompt}`, exact: true }).click();
    const details = page.getByRole('dialog', { name: 'Image details' });
    await expect(details.locator('.cost-total-row strong')).toHaveText('$0.0011');
    const reloaded = await readSavedImage(page);
    await writeFile(testInfo.outputPath('saved-lineage.json'), JSON.stringify(reloaded, null, 2));
    expect(reloaded.steps).toEqual(saved.steps);
    expect(reloaded.image.costLedger).toEqual(saved.image.costLedger);
    await details.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.getByText('No unsaved changes')).toBeVisible();
    await expect(page.getByRole('slider', { name: 'Brightness', exact: true })).toHaveValue('100');
});

test('a saved draft stays retired across reload and an old cleanup retry spares newer edits', async ({ context, page }, testInfo) => {
    await page.getByRole('slider', { name: 'Brightness', exact: true }).fill('130');
    await failDraftDeletionOnce(page);
    await page.evaluate((id) => {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (value, key) {
            if (key === `editor_${id}_draft`) throw new Error('Draft writes unavailable');
            return put.call(this, value, key);
        };
    }, imageId);
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    const retry = page.getByRole('button', { name: 'Retry cleanup' });
    await expect(retry).toBeVisible();

    const reopened = await context.newPage();
    await reopened.goto('/');
    await reopened.getByRole('button', { name: `Open image: ${imagePrompt}`, exact: true }).click();
    await reopened.getByRole('dialog').getByRole('button', { name: 'Edit', exact: true }).click();
    const brightness = reopened.getByRole('slider', { name: 'Brightness', exact: true });
    await expect(reopened.getByText('No unsaved changes')).toBeVisible();
    await expect(brightness).toHaveValue('100');
    await brightness.fill('115');
    await expect(reopened.getByRole('button', { name: 'Save changes' })).toBeEnabled();

    await retry.click();
    await expect(retry).toBeHidden();
    await reopened.reload();
    await expect(brightness).toHaveValue('115');
    await expect(reopened.getByRole('button', { name: 'Save changes' })).toBeEnabled();
    await reopened.screenshot({ path: testInfo.outputPath('newer-draft.png') });
});

test('archive and lineage failures keep the paid edit available for Save changes', async ({ page }, testInfo) => {
    await applyEdit(page, firstPrompt, 2);
    const save = page.getByRole('button', { name: 'Save changes', exact: true });
    for (const target of ['archive', 'lineage'] as const) {
        await page.evaluate(async (target) => {
            const path = '/src/db/AuraPersistence.ts';
            const { archiveMetadataPort, lineageMetadataPort }: typeof import('../src/db/AuraPersistence') = await import(path);
            const port = target === 'archive' ? archiveMetadataPort : lineageMetadataPort;
            const persist = port.save.bind(port);
            port.save = async () => {
                port.save = persist;
                throw new Error(`Could not write ${target}`);
            };
        }, target);
        await save.click();
        await expect(page.getByRole('alert')).toContainText(`Could not write ${target}`);
        await expect(save).toBeEnabled();
        await page.reload();
        await expect(page.locator('.layer-name')).toHaveCount(2);
        await expect(save).toBeEnabled();
    }
    await save.click();
    await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
    const saved = await readSavedImage(page);
    expect(saved.steps).toMatchObject([{ stepType: 'ai-edit' }]);
    expect(saved.image.costLedger.items).toMatchObject([{ id: 'source' }, { kind: 'image-edit', amountUsd: 0.0007 }]);
    await writeFile(testInfo.outputPath('retried-save.json'), JSON.stringify(saved, null, 2));
});

test('saving in one tab leaves a more recent draft from another tab intact', async ({ context, page }, testInfo) => {
    await page.getByRole('slider', { name: 'Brightness', exact: true }).fill('130');
    const other = await context.newPage();
    await other.goto('/');
    const brightness = other.getByRole('slider', { name: 'Brightness', exact: true });
    await expect(brightness).toHaveValue('130');
    await brightness.fill('115');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByText('Changes saved', { exact: true })).toBeVisible();
    await other.reload();
    await other.getByRole('button', { name: `Open image: ${imagePrompt}`, exact: true }).click();
    await other.getByRole('dialog').getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(brightness).toHaveValue('115');
    await expect(other.getByRole('button', { name: 'Save changes' })).toBeEnabled();
    await other.screenshot({ path: testInfo.outputPath('concurrent-draft.png') });
});
