import { SQLocal } from 'sqlocal';
import { storage } from '../services/StorageService';

const filename = 'aura_database.sqlite3';
const schemaMarker = 'aura_archive_schema_ready';
const missing = 'The archive database or its tables are missing.';
const unreadable = 'The archive database is damaged or unavailable.';

async function requireFile() {
    const directory = await navigator.storage.getDirectory();
    await directory.getFileHandle(filename);
}

async function requireTables(db: SQLocal) {
    // An empty SQLite database passes quick_check, even after OPFS file loss.
    await db.sql`SELECT 1 FROM images, lineage_steps LIMIT 0`;
}

async function openDatabase() {
    const initialized = await storage.load(schemaMarker);
    // SQLocal opens with CREATE. Check before constructing it to preserve evidence.
    const hasAssets = !initialized && (await storage.listKeys()).some(key => /^(img|ref|layer)_/.test(key));
    if (initialized || hasAssets) await requireFile();
    const db = new SQLocal(filename);
    const info = await db.getDatabaseInfo();
    if (info.storageType !== 'opfs') throw new Error('Persistent browser storage is unavailable.');
    const columns = await db.sql<{ name: string }>`PRAGMA table_info(images)`;
    const hasColumn = (name: string) => columns.some(column => column.name === name);
    // Early archives had only images. Layer stacks were introduced after history.
    if (initialized || hasColumn('layer_stack')) await requireTables(db);
    if (!columns.length && (hasAssets || info.databaseSizeBytes)) throw new Error(missing);
    if (info.databaseSizeBytes) {
        const [result] = await db.sql`PRAGMA quick_check(1)`;
        if (result.quick_check !== 'ok') throw new Error(unreadable);
    }

    await db.transaction(async ({ sql }) => {
        if (!columns.length) await sql`CREATE TABLE images (
            id TEXT PRIMARY KEY, url TEXT NOT NULL, prompt TEXT, quality TEXT,
            aspectRatio TEXT, background TEXT, timestamp TEXT, model TEXT, width INTEGER, height INTEGER
        )`;
        for (const [name, type] of Object.entries({
            ref_ids: 'TEXT', style: 'TEXT', lighting: 'TEXT', palette: 'TEXT', layer_stack: 'TEXT',
            favorite: 'INTEGER', actual_parameters: 'TEXT', cost_ledger: 'TEXT',
            recovery_placeholder: 'INTEGER NOT NULL DEFAULT 0',
        })) {
            if (!hasColumn(name)) await sql(`ALTER TABLE images ADD COLUMN ${name} ${type}`);
        }

        await sql`CREATE TABLE IF NOT EXISTS lineage_steps (
            id TEXT PRIMARY KEY, archiveImageId TEXT NOT NULL, parentStepId TEXT,
            stepType TEXT NOT NULL, timestamp TEXT NOT NULL, metadata TEXT
        )`;
        await sql`CREATE INDEX IF NOT EXISTS idx_lineage_steps_archive_image_id ON lineage_steps (archiveImageId, timestamp)`;
        await sql`CREATE INDEX IF NOT EXISTS idx_lineage_steps_parent_step_id ON lineage_steps (parentStepId)`;
    });
    if (!initialized) await storage.save(schemaMarker, '1');
    return db;
}

export class ArchiveDatabase {
    private connection?: Promise<SQLocal>;
    private failure?: Error;
    private readonly events = new EventTarget();

    getFailure = () => this.failure;
    subscribe = (listener: () => void) => {
        this.events.addEventListener('failure', listener);
        return () => this.events.removeEventListener('failure', listener);
    };

    private pause(cause: unknown): never {
        if (!this.failure) {
            const absent = (cause instanceof DOMException && cause.name === 'NotFoundError')
                || (cause instanceof Error && cause.message === missing) || /no such table/i.test(String(cause));
            this.failure = new Error(absent ? missing : unreadable, { cause });
            this.events.dispatchEvent(new Event('failure'));
        }
        throw this.failure;
    }

    private async connect() {
        try {
            return await navigator.locks.request('aura:archive-schema', openDatabase);
        } catch (error) {
            return this.pause(error);
        }
    }

    async init() {
        if (this.failure) throw this.failure;
        this.connection ??= this.connect();
        return this.connection;
    }

    // Reading the directory also keeps idle Chromium private profiles active during inference.
    async check() {
        const db = await this.init();
        try {
            await requireFile();
            await requireTables(db);
        } catch (error) {
            this.pause(error);
        }
    }

    async write(query: TemplateStringsArray | string, ...params: unknown[]) {
        await this.check();
        return this.sql(query, ...params);
    }

    async sql<T extends Record<string, unknown>>(query: TemplateStringsArray | string, ...params: unknown[]) {
        const db = await this.init();
        try {
            return await db.sql<T>(query, ...params);
        } catch (error) {
            if (/no such table|SQLITE_(CORRUPT|NOTADB|IOERR|CANTOPEN)|database disk image is malformed/i.test(String(error))) {
                this.pause(error);
            }
            throw error;
        }
    }
}
