import { ArchiveDatabase } from '../db/ArchiveDatabase';
import type { ArchiveImage, ArchiveImageSummary, ArchiveLayerStack } from '../db/types';
import { parseActualImageParameters } from '../db/actualImageParameters';
import type { ArchiveMetadataRecord } from './ArchiveStore';
import { createDurableLayerStackMetadata } from './ArchiveAssets';
import { parseStoredLayerStack } from './ArchiveLayerMetadata';
import { sanitizeApiCostLedger } from '../costs/apiCost';

type ArchiveImageRow = Omit<ArchiveImage, 'model' | 'favorite' | 'references' | 'layerStack' | 'actualParameters' | 'costLedger'> & {
    model: string | null;
    favorite?: number | null;
    ref_ids?: string | null;
    layer_stack?: string | null;
    actual_parameters?: string | null;
    cost_ledger?: string | null;
    recovery_placeholder: number;
};

// The orphan scan and manifest recovery can race. Only upgrade a placeholder that
// is still untouched at write time, keeping any explicit favorite choice.
const upgradePlaceholder = `ON CONFLICT(id) DO UPDATE SET
    url = excluded.url, prompt = excluded.prompt, quality = excluded.quality, aspectRatio = excluded.aspectRatio,
    background = excluded.background, timestamp = excluded.timestamp, model = excluded.model,
    width = excluded.width, height = excluded.height, favorite = COALESCE(images.favorite, excluded.favorite),
    ref_ids = excluded.ref_ids, style = excluded.style, lighting = excluded.lighting, palette = excluded.palette,
    layer_stack = excluded.layer_stack, actual_parameters = excluded.actual_parameters, cost_ledger = excluded.cost_ledger,
    recovery_placeholder = 0
    WHERE images.recovery_placeholder = 1`;

export class SQLiteArchiveMetadataPort {
    private readonly db: ArchiveDatabase;

    constructor(db = new ArchiveDatabase()) {
        this.db = db;
    }

    async init() {
        await this.db.init();
    }

    async save(record: ArchiveMetadataRecord): Promise<void> {
        await this.write(record, 'REPLACE');
    }

    async insertIfAbsent(record: ArchiveMetadataRecord): Promise<void> {
        await this.write(record, 'IGNORE');
    }

    async recover(record: ArchiveMetadataRecord): Promise<boolean> {
        return this.write(record, 'RECOVER');
    }

    private async write(record: ArchiveMetadataRecord, conflict: 'REPLACE' | 'IGNORE' | 'RECOVER'): Promise<boolean> {
        const insert = conflict === 'RECOVER' ? 'INSERT' : `INSERT OR ${conflict}`;
        const rows = await this.db.write(
            `${insert} INTO images (id, url, prompt, quality, aspectRatio, background, timestamp, model, width, height,
                 favorite, ref_ids, style, lighting, palette, layer_stack, actual_parameters, cost_ledger, recovery_placeholder)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ${conflict === 'RECOVER' ? upgradePlaceholder : ''}
             RETURNING id`,
            record.id,
            record.storedUrl,
            record.prompt,
            record.quality,
            record.aspectRatio,
            record.background,
            record.timestamp,
            record.model || null,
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
            record.recoveryPlaceholder ? 1 : 0,
        );
        return rows.length > 0;
    }

    async list(): Promise<ArchiveMetadataRecord[]> {
        const rows = await this.db.sql<ArchiveImageRow>`SELECT * FROM images ORDER BY timestamp DESC`;
        return rows.map(toArchiveMetadataRecord);
    }

    async get(id: string): Promise<ArchiveMetadataRecord | null> {
        const [row] = await this.db.sql<ArchiveImageRow>`SELECT * FROM images WHERE id = ${id}`;
        return row ? toArchiveMetadataRecord(row) : null;
    }

    async listSummaries() {
        const rows = await this.db.sql<ArchiveSummaryRow & { has_inline_image: number }>`
            SELECT id, prompt, quality, timestamp, favorite, model, recovery_placeholder, substr(url, 1, 5) = 'data:' AS has_inline_image
            FROM images ORDER BY timestamp DESC
        `;
        return rows.map((row) => ({
            ...toArchiveSummary(row),
            inline: row.has_inline_image === 1,
        }));
    }

    async setFavorite(id: string, favorite: boolean): Promise<void> {
        const rows = await this.db.write`UPDATE images SET favorite = ${favorite ? 1 : 0} WHERE id = ${id} RETURNING id`;
        if (rows.length === 0) {
            throw new Error('Archive image no longer exists');
        }
    }

    async remove(id: string): Promise<void> {
        await this.db.write`DELETE FROM images WHERE id = ${id}`;
    }
}

type ArchiveSummaryRow = Pick<ArchiveImageRow, keyof ArchiveImageSummary | 'recovery_placeholder'>;

function toArchiveSummary(row: ArchiveSummaryRow): ArchiveImageSummary {
    return {
        id: row.id,
        prompt: row.prompt,
        quality: row.quality,
        timestamp: row.timestamp,
        favorite: parseFavorite(row.favorite),
        // Older recovery placeholders stored the default model despite having no generation metadata.
        model: row.recovery_placeholder ? undefined : row.model ?? undefined,
    };
}

function toArchiveMetadataRecord(row: ArchiveImageRow): ArchiveMetadataRecord {
    return {
        ...toArchiveSummary(row),
        storedUrl: row.url,
        recoveryPlaceholder: row.recovery_placeholder === 1,
        aspectRatio: row.aspectRatio,
        background: row.background,
        costLedger: parseCostLedger(row.cost_ledger),
        width: optionalNumber(row.width),
        height: optionalNumber(row.height),
        style: row.style,
        lighting: row.lighting,
        palette: row.palette,
        actualParameters: parseActualParameters(row.actual_parameters),
        referenceIds: parseReferenceIds(row.ref_ids),
        layerStack: parseLayerStack(row.layer_stack),
    };
}

const parseReferenceIds = (value?: string | null): number[] => {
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

const parseLayerStack = (value?: string | null): ArchiveLayerStack | undefined => {
    if (!value) {
        return undefined;
    }

    try {
        return parseStoredLayerStack(JSON.parse(value));
    } catch {
        return undefined;
    }
};
