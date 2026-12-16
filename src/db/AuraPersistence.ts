import { SQLiteArchiveMetadataPort } from '../archive/SQLiteArchiveMetadataPort';
import { SQLiteLineageMetadataPort } from '../lineage/SQLiteLineageMetadataPort';
import { ArchiveDatabase } from './ArchiveDatabase';

export const archiveDatabase = new ArchiveDatabase();
export const archiveMetadataPort = new SQLiteArchiveMetadataPort(archiveDatabase);
export const lineageMetadataPort = new SQLiteLineageMetadataPort(archiveDatabase);

export async function initializeAuraPersistence() {
    await archiveDatabase.init();
}
