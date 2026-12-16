import { ArchiveDatabase } from '../db/ArchiveDatabase';
import type { LineageStep } from './types';

type LineageStepRow = Omit<LineageStep, 'metadata'> & {
    metadata: string | null;
};

export class SQLiteLineageMetadataPort {
    private readonly db: ArchiveDatabase;

    constructor(db = new ArchiveDatabase()) {
        this.db = db;
    }

    async init() {
        await this.db.init();
    }

    async save(step: LineageStep): Promise<void> {
        await this.write(step, 'REPLACE');
    }

    async insertIfAbsent(step: LineageStep): Promise<boolean> {
        return this.write(step, 'IGNORE');
    }

    private async write(step: LineageStep, conflict: 'REPLACE' | 'IGNORE'): Promise<boolean> {
        const rows = await this.db.write(
            `INSERT OR ${conflict} INTO lineage_steps (id, archiveImageId, parentStepId, stepType, timestamp, metadata)
             VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
            step.id, step.archiveImageId, step.parentStepId, step.stepType, step.timestamp, JSON.stringify(step.metadata),
        );
        return rows.length > 0;
    }

    async getById(id: string): Promise<LineageStep | null> {
        const result = await this.db.sql`SELECT * FROM lineage_steps WHERE id = ${id}`;
        const row = (result as LineageStepRow[])[0];

        return row ? hydrateLineageStep(row) : null;
    }

    async getByArchiveImageId(archiveImageId: string): Promise<LineageStep[]> {
        const result = await this.db.sql`
            SELECT *
            FROM lineage_steps
            WHERE archiveImageId = ${archiveImageId}
            ORDER BY timestamp ASC, id ASC
        `;

        return (result as LineageStepRow[]).map(hydrateLineageStep);
    }

    async getChildren(parentStepId: string): Promise<LineageStep[]> {
        const result = await this.db.sql`
            SELECT *
            FROM lineage_steps
            WHERE parentStepId = ${parentStepId}
            ORDER BY timestamp ASC, id ASC
        `;

        return (result as LineageStepRow[]).map(hydrateLineageStep);
    }
}

function hydrateLineageStep(row: LineageStepRow): LineageStep {
    return {
        id: row.id,
        archiveImageId: row.archiveImageId,
        parentStepId: row.parentStepId,
        stepType: row.stepType,
        timestamp: row.timestamp,
        metadata: parseMetadata(row.metadata),
    };
}

function parseMetadata(value: string | null): Record<string, unknown> {
    if (!value) {
        return {};
    }

    try {
        const parsed = JSON.parse(value) as unknown;

        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
        }

        return {};
    } catch {
        return {};
    }
}
