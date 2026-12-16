import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { blockExternalRequests } from './fixtures/isolatedRoutes';
import { persistentTest } from './fixtures/persistentBrowser';

const png = await readFile(new URL('./fixtures/four-colors.png', import.meta.url));
const url = 'data:image/png;base64,' + png.toString('base64');

async function seed(page: Page) {
    await page.goto('/');
    await page.evaluate(async (url) => {
        const archive = '/src/archive/ArchiveStore.ts';
        const lineage = '/src/lineage/LineageStore.ts';
        const { archiveStore }: typeof import('../src/archive/ArchiveStore') = await import(archive);
        const { lineageStore }: typeof import('../src/lineage/LineageStore') = await import(lineage);
        await archiveStore.save({ id: 'trial', url, prompt: 'Original artwork', quality: 'high',
            aspectRatio: '1:1', background: 'auto', references: [url] });
        await lineageStore.save({ id: 'step', archiveImageId: 'trial', stepType: 'generation',
            timestamp: new Date().toISOString(), parentStepId: null, metadata: { prompt: 'Original history' } });
    }, url);
}

async function verify(page: Page) {
    const saved = await page.evaluate(async () => {
        const archive = '/src/archive/ArchiveStore.ts';
        const lineage = '/src/lineage/LineageStore.ts';
        const { archiveStore }: typeof import('../src/archive/ArchiveStore') = await import(archive);
        const { lineageStore }: typeof import('../src/lineage/LineageStore') = await import(lineage);
        return { image: await archiveStore.get('trial'), history: await lineageStore.getByArchiveImageId('trial') };
    });
    expect(saved.image).toMatchObject({ url, prompt: 'Original artwork', references: [url] });
    expect(saved.history).toMatchObject([{ id: 'step', metadata: { prompt: 'Original history' } }]);
    return saved;
}

const idleRun = process.env.AURA_E2E_STORAGE_IDLE === '1';
for (const [profile, run] of [['disk', persistentTest], ['private', test]] as const) {
    if (profile === 'private' && !idleRun) continue;
    run(`archive survives idle inference and reload in a ${profile} profile`, async ({ context, page, baseURL }, testInfo) => {
        const idle = idleRun ? 665_000 : 0;
        testInfo.setTimeout(idle + 60_000);
        await blockExternalRequests(context, baseURL);
        await seed(page);
        const before = await verify(page);
        const started = await page.evaluate(() => performance.timeOrigin);
        if (idle) await new Promise(resolve => setTimeout(resolve, idle));
        expect(await page.evaluate(() => performance.timeOrigin)).toBe(started);
        expect(await verify(page)).toEqual(before);
        await page.reload();
        const after = await verify(page);
        expect(after).toEqual(before);
        await testInfo.attach('archive-idle.json', { body: JSON.stringify({ idle, before, after }), contentType: 'application/json' });
    });
}

for (const fault of ['missing', 'corrupt']) {
    test(`a ${fault} database blocks writes and allows a read-only rescue ZIP`, async ({ page, context, baseURL }, testInfo) => {
        await blockExternalRequests(context, baseURL);
        await seed(page);
        await page.route('/empty', route => route.fulfill({ contentType: 'text/html', body: '<title>Offline</title>' }));
        await page.goto('/empty');
        const damaged = await page.evaluate(async fault => {
            const dir = await navigator.storage.getDirectory();
            const file = 'aura_database.sqlite3';
            if (fault === 'missing') {
                await dir.removeEntry(file);
                return null;
            }
            const handle = await dir.getFileHandle(file);
            const bytes = new Uint8Array(await (await handle.getFile()).arrayBuffer());
            bytes[100] = 0xff; // Invalid SQLite page type on the schema root.
            const writer = await handle.createWritable();
            await writer.write(bytes);
            await writer.close();
            return Array.from(bytes);
        }, fault);
        await page.goto('/');
        await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Archive' }).click();
        const alert = page.getByRole('alert').filter({ hasText: 'Archive paused' });
        await expect(alert).toBeVisible();
        await expect(page.getByRole('alert')).toHaveCount(1);
        const blocked = await page.evaluate(async (url) => {
            const path = '/src/db/AuraPersistence.ts';
            const { archiveMetadataPort, lineageMetadataPort }: typeof import('../src/db/AuraPersistence') = await import(path);
            const results = await Promise.allSettled([
                archiveMetadataPort.remove('trial'),
                lineageMetadataPort.save({ id: 'new', archiveImageId: 'trial', parentStepId: null,
                    stepType: 'generation', metadata: {}, timestamp: new Date().toISOString() }),
            ]);
            const storagePath = '/src/services/StorageService.ts';
            const { storage }: typeof import('../src/services/StorageService') = await import(storagePath);
            return results.every(r => r.status === 'rejected') && await storage.load('img_trial') === url;
        }, url);
        expect(blocked).toBe(true);
        const downloading = page.waitForEvent('download');
        await alert.getByRole('button', { name: 'Download recovery ZIP' }).click();
        const download = await downloading;
        await download.saveAs(testInfo.outputPath('recovery.zip'));
        const zip = await JSZip.loadAsync(await readFile(await download.path()));
        for (const key of ['img_trial', 'ref_trial_0']) {
            expect(await zip.file(key + '.png')?.async('nodebuffer')).toEqual(png);
        }
        const remaining = await page.evaluate(async () => {
            const dir = await navigator.storage.getDirectory();
            try {
                const handle = await dir.getFileHandle('aura_database.sqlite3');
                return Array.from(new Uint8Array(await (await handle.getFile()).arrayBuffer()));
            } catch (error) {
                if (error instanceof DOMException && error.name === 'NotFoundError') return null;
                throw error;
            }
        });
        expect(remaining).toEqual(damaged);
        await page.screenshot({ path: testInfo.outputPath('archive-paused.png') });
    });
}

test('losing history during a session pauses the archive across reloads', async ({ context, page, baseURL }, testInfo) => {
    await blockExternalRequests(context, baseURL);
    await seed(page);
    await page.evaluate(async () => {
        const path = '/node_modules/sqlocal/dist/index.js';
        const { SQLocal }: typeof import('sqlocal') = await import(path);
        const external = new SQLocal('aura_database.sqlite3');
        await external.sql('DROP TABLE lineage_steps');
        await external.destroy();
    });
    await expect(page.evaluate(async () => {
        const path = '/src/archive/ArchiveStore.ts';
        const { archiveStore }: typeof import('../src/archive/ArchiveStore') = await import(path);
        await archiveStore.setFavorite('trial', true);
    })).rejects.toThrow();
    const readHistory = () => page.evaluate(async () => {
        const path = '/src/lineage/LineageStore.ts';
        const { lineageStore }: typeof import('../src/lineage/LineageStore') = await import(path);
        return lineageStore.getByArchiveImageId('trial');
    });
    await expect(readHistory()).rejects.toThrow();
    const warning = page.getByRole('alert').filter({ hasText: 'Archive paused' });
    await expect(warning).toBeVisible();
    await page.reload();
    await expect(warning).toBeVisible();
    await expect(readHistory()).rejects.toThrow();
    await page.screenshot({ path: testInfo.outputPath('missing-history.png') });
});

for (const state of ['intact', 'missing']) {
    test(`upgrade protects legacy image files when the database is ${state}`, async ({ page, context, baseURL }, testInfo) => {
        await blockExternalRequests(context, baseURL);
        await page.route('/legacy', route => route.fulfill({
            contentType: 'text/html',
            headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
            body: '<title>Legacy archive</title>',
        }));
        await page.goto('/legacy');
        await page.evaluate(async ({ state, url }) => {
            const storagePath = '/src/services/StorageService.ts';
            const { storage }: typeof import('../src/services/StorageService') = await import(storagePath);
            await storage.save('img_legacy', url);
            if (state === 'missing') return;
            const path = '/node_modules/sqlocal/dist/index.js';
            const { SQLocal }: typeof import('sqlocal') = await import(path);
            const db = new SQLocal('aura_database.sqlite3');
            await db.sql`CREATE TABLE images (id TEXT PRIMARY KEY, url TEXT NOT NULL, prompt TEXT, quality TEXT,
                aspectRatio TEXT, background TEXT, timestamp TEXT, model TEXT, width INTEGER, height INTEGER)`;
            await db.sql`INSERT INTO images (id, url, prompt, quality, aspectRatio, background, timestamp)
                VALUES ('legacy', 'legacy', 'Before history', 'high', '1:1', 'auto', '2026-01-01')`;
            await db.destroy();
        }, { state, url });
        await page.goto('/');
        if (state === 'intact') {
            await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Archive' }).click();
            await expect(page.getByRole('button', { name: 'Open image: Before history' })).toBeVisible();
            await page.reload();
            await expect(page.getByRole('button', { name: 'Open image: Before history' })).toBeVisible();
        } else {
            await expect(page.getByRole('alert').filter({ hasText: 'Archive paused' })).toBeVisible();
            await expect(page.evaluate(async () => {
                await (await navigator.storage.getDirectory()).getFileHandle('aura_database.sqlite3');
            })).rejects.toThrow(/NotFoundError/);
        }
        await page.screenshot({ path: testInfo.outputPath('upgrade.png') });
    });
}
