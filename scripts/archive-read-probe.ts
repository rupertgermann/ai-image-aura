type Read = { key: string; characters: number };

declare global {
    interface Window {
        archiveReads: Read[];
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
}
