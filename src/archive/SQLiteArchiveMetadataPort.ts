import { SQLocal } from 'sqlocal';
import type { ArchiveImage, ArchiveImageSummary, ArchiveLayerStack } from '../db/types';
import { parseActualImageParameters } from '../db/actualImageParameters';
import type { ArchiveMetadataRecord } from './ArchiveStore';
import { OPENAI_IMAGE_MODEL } from '../utils/openaiModels';
import { createDurableLayerStackMetadata } from './ArchiveAssets';
import { parseStoredLayerStack } from './ArchiveLayerMetadata';
import { sanitizeApiCostLedger } from '../costs/apiCost';

type ArchiveImageRow = ArchiveImage & {
    favorite?: number | null;
    ref_ids?: string;
    layer_stack?: string;
    actual_parameters?: string | null;
    cost_ledger?: string | null;
};

export class SQLiteArchiveMetadataPort {
    private sql: SQLocal;
    private initializationPromise: Promise<void> | null = null;

    constructor() {
        this.sql = new SQLocal('aura_database.sqlite3');
    }

    init(): Promise<void> {
        if (!this.initializationPromise) {
            this.initializationPromise = this.initializeSchema().catch((error) => {
                this.initializationPromise = null;
                throw error;
            });
        }

        return this.initializationPromise;
    }

    private async initializeSchema(): Promise<void> {
        await this.sql.sql`
            CREATE TABLE IF NOT EXISTS images (
                id TEXT PRIMARY KEY,
                url TEXT NOT NULL,
                prompt TEXT,
                quality TEXT,
                aspectRatio TEXT,
                background TEXT,
                timestamp TEXT,
                model TEXT,
                width INTEGER,
                height INTEGER,
                favorite INTEGER,
                ref_ids TEXT,
                style TEXT
            );
        `;

        await this.sql.sql`ALTER TABLE images ADD COLUMN ref_ids TEXT`.catch(() => null);
        await this.sql.sql`ALTER TABLE images ADD COLUMN style TEXT`.catch(() => null);
        await this.sql.sql`ALTER TABLE images ADD COLUMN lighting TEXT`.catch(() => null);
        await this.sql.sql`ALTER TABLE images ADD COLUMN palette TEXT`.catch(() => null);
        await this.sql.sql`ALTER TABLE images ADD COLUMN layer_stack TEXT`.catch(() => null);
        await this.sql.sql`ALTER TABLE images ADD COLUMN favorite INTEGER`.catch(() => null);
        await this.sql.sql`ALTER TABLE images ADD COLUMN actual_parameters TEXT`.catch(() => null);
        await this.sql.sql`ALTER TABLE images ADD COLUMN cost_ledger TEXT`.catch(() => null);
    }

    async save(record: ArchiveMetadataRecord): Promise<void> {
        await this.write(record, 'REPLACE');
    }

    async insertIfAbsent(record: ArchiveMetadataRecord): Promise<void> {
        await this.write(record, 'IGNORE');
    }

    private async write(record: ArchiveMetadataRecord, conflict: 'REPLACE' | 'IGNORE'): Promise<void> {
        await this.init();
        await this.sql.sql(
            `INSERT OR ${conflict} INTO images (id, url, prompt, quality, aspectRatio, background, timestamp, model, width, height, favorite, ref_ids, style, lighting, palette, layer_stack, actual_parameters, cost_ledger)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            record.id,
            record.storedUrl,
            record.prompt,
            record.quality,
            record.aspectRatio,
            record.background,
            record.timestamp,
            record.model || OPENAI_IMAGE_MODEL,
            record.width ?? null,
            record.height ?? null,
            record.favorite ? 1 : null,
            JSON.stringify(record.referenceIds),
            record.style || null,
            record.lighting || null,
            record.palette || null,
            record.layerStack ? JSON.stringify(createDurableLayerStackMetadata(record.layerStack)) : null,
            record.actualParameters ? JSON.stringify(record.actualParameters) : null,
            record.costLedger ? JSON.stringify(record.costLedger) : null,
        );
    }

    async list(): Promise<ArchiveMetadataRecord[]> {
        await this.init();
        const result = await this.sql.sql`SELECT * FROM images ORDER BY timestamp DESC`;
        const images = result as ArchiveImageRow[];

        return images.map((image) => ({
            id: image.id,
            storedUrl: image.url,
            prompt: image.prompt,
            quality: image.quality,
            aspectRatio: image.aspectRatio,
            background: image.background,
            timestamp: image.timestamp,
            model: image.model,
            width: optionalNumber(image.width),
            height: optionalNumber(image.height),
            favorite: parseFavorite(image.favorite),
            style: image.style,
            lighting: image.lighting,
            palette: image.palette,
            actualParameters: parseActualParameters(image.actual_parameters),
            costLedger: parseCostLedger(image.cost_ledger),
            referenceIds: parseReferenceIds(image.ref_ids),
            layerStack: parseLayerStack(image.layer_stack),
        }));
    }

    async get(id: string): Promise<ArchiveMetadataRecord | null> {
        await this.init();
        const result = await this.sql.sql`SELECT * FROM images WHERE id = ${id}`;
        const row = (result as ArchiveImageRow[])[0];

        if (!row) {
            return null;
        }

        return {
            id: row.id,
            storedUrl: row.url,
            prompt: row.prompt,
            quality: row.quality,
            aspectRatio: row.aspectRatio,
            background: row.background,
            timestamp: row.timestamp,
            model: row.model,
            width: optionalNumber(row.width),
            height: optionalNumber(row.height),
            favorite: parseFavorite(row.favorite),
            style: row.style,
            lighting: row.lighting,
            palette: row.palette,
            actualParameters: parseActualParameters(row.actual_parameters),
            costLedger: parseCostLedger(row.cost_ledger),
            referenceIds: parseReferenceIds(row.ref_ids),
            layerStack: parseLayerStack(row.layer_stack),
        };
    }

    async listSummaries() {
        await this.init();
        const rows = await this.sql.sql`
            SELECT id, prompt, quality, timestamp, favorite, cost_ledger, substr(url, 1, 5) = 'data:' AS has_inline_image
            FROM images ORDER BY timestamp DESC
        `;
        return (rows as (ArchiveSummaryRow & { has_inline_image: number })[]).map((row) => ({
            ...toArchiveSummary(row),
            inline: row.has_inline_image === 1,
        }));
    }

    async setFavorite(id: string, favorite: boolean): Promise<void> {
        await this.init();
        const rows = await this.sql.sql`UPDATE images SET favorite = ${favorite ? 1 : null} WHERE id = ${id} RETURNING id`;
        if (rows.length === 0) {
            throw new Error('Archive image no longer exists');
        }
    }

    async remove(id: string): Promise<void> {
        await this.init();
        await this.sql.sql`DELETE FROM images WHERE id = ${id}`;
    }
}

type ArchiveSummaryRow = Pick<ArchiveImageRow, 'id' | 'prompt' | 'quality' | 'timestamp' | 'favorite' | 'cost_ledger'>;

function toArchiveSummary(row: ArchiveSummaryRow): ArchiveImageSummary {
    return {
        id: row.id,
        prompt: row.prompt,
        quality: row.quality,
        timestamp: row.timestamp,
        favorite: parseFavorite(row.favorite),
        costLedger: parseCostLedger(row.cost_ledger),
    };
}

const parseReferenceIds = (value?: string): number[] => {
    if (!value) {
        return [];
    }

    try {
        return JSON.parse(value) as number[];
    } catch {
        return [];
    }
};

const parseCostLedger = (value?: string | null): ArchiveImage['costLedger'] | undefined => {
    if (!value) {
        return undefined;
    }

    try {
        return sanitizeApiCostLedger(JSON.parse(value) as unknown);
    } catch {
        return undefined;
    }
};

const optionalNumber = (value: unknown): number | undefined => {
    return typeof value === 'number' ? value : undefined;
};

const parseFavorite = (value: unknown): boolean | undefined => {
    return value === 1 || value === true ? true : undefined;
};

const parseActualParameters = (value?: string | null): ArchiveImage['actualParameters'] | undefined => {
    if (!value) {
        return undefined;
    }

    try {
        return parseActualImageParameters(JSON.parse(value));
    } catch {
        return undefined;
    }
};

const parseLayerStack = (value?: string): ArchiveLayerStack | undefined => {
    if (!value) {
        return undefined;
    }

    try {
        return parseStoredLayerStack(JSON.parse(value));
    } catch {
        return undefined;
    }
};
