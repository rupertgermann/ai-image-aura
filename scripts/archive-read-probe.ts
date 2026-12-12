type Read = { key: string; characters: number };

declare global {
    interface Window {
        archiveReads: Read[];
        archiveScanned: boolean;
    }
}

/** Install before navigation so the measurement includes completed startup reads only. */
export function observeArchiveReads() {
    window.archiveReads = [];
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (key) {
        const request = get.call(this, key);
        if (typeof key === 'string' && /^(img|ref|layer)_/.test(key)) {
            request.addEventListener('success', () => {
                if (typeof request.result === 'string') window.archiveReads.push({ key, characters: request.result.length });
            });
        }
        return request;
    };
    // Both cold startup paths enumerate storage keys to recover orphaned images.
    const keys = IDBObjectStore.prototype.getAllKeys;
    IDBObjectStore.prototype.getAllKeys = function (...args) {
        const request = keys.apply(this, args);
        request.addEventListener('success', () => {
            if (request.result.includes('img_perf-299')) window.archiveScanned = true;
        });
        return request;
    };
}
