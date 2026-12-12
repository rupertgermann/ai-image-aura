import type { ArchiveImageWrite, ArchiveStore } from './ArchiveStore';

/** An isolated, single-image writer for tests that exercise save behavior without a database. */
export function testArchiveWriter(overrides: Partial<ArchiveImageWrite> = {}): Pick<ArchiveStore, 'withImageWrite'> {
    return {
        withImageWrite: (id, write) => write({
            get: async () => null,
            save: async image => ({ ...image, id, timestamp: image.timestamp ?? '2026-10-24' }),
            remove: async () => {},
            ...overrides,
        }),
    };
}
