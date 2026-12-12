import { useState, useEffect, useCallback } from 'react';
import { archiveStore, summarizeImage, type ArchiveStore } from '../archive/ArchiveStore';
import type { ArchiveImage, ArchiveImageSummary } from '../db/types';

type ArchiveOperation = 'load' | 'save' | 'delete';

interface UseImageArchiveOptions {
    store?: ArchiveStore;
    loadOnMount?: boolean;
    onError?: (error: Error, operation: ArchiveOperation) => void;
}

export const sortImagesByTimestamp = (images: ArchiveImageSummary[]) => {
    return [...images].sort((left, right) => right.timestamp.localeCompare(left.timestamp));
};

export function filterArchiveImages(
    images: ArchiveImageSummary[],
    options: { search: string; favoritesOnly: boolean },
) {
    const search = options.search.trim().toLowerCase();

    return images.filter((image) => {
        if (options.favoritesOnly && !image.favorite) {
            return false;
        }

        return search.length === 0 || image.prompt.toLowerCase().includes(search);
    });
}

export function useImageArchive(options: UseImageArchiveOptions = {}) {
    const store = options.store ?? archiveStore;
    const onError = options.onError;
    const [images, setImages] = useState<ArchiveImageSummary[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<Error | null>(null);

    const loadImages = useCallback(async () => {
        try {
            setLoading(true);
            const data = await store.listSummaries();
            setError(null);
            setImages(sortImagesByTimestamp(data));
        } catch (err) {
            const nextError = err instanceof Error ? err : new Error('Failed to load images');
            setError(nextError);
            onError?.(nextError, 'load');
        } finally {
            setLoading(false);
        }
    }, [onError, store]);

    const publishSavedImage = useCallback((image: ArchiveImage) => {
        setError(null);
        setImages((current) => sortImagesByTimestamp([
            summarizeImage(image),
            ...current.filter((entry) => entry.id !== image.id),
        ]));
    }, []);

    const setFavorite = async (id: string, favorite: boolean): Promise<void> => {
        try {
            setError(null);
            await store.setFavorite(id, favorite);
            setImages((current) => current.map((image) => image.id === id
                ? { ...image, favorite: favorite ? true : undefined }
                : image));
        } catch (err) {
            const nextError = err instanceof Error ? err : new Error('Failed to save image');
            setError(nextError);
            onError?.(nextError, 'save');
            throw err;
        }
    };

    const deleteImage = async (id: string) => {
        try {
            setError(null);
            await store.remove(id);
            setImages((current) => current.filter((entry) => entry.id !== id));
        } catch (err) {
            const nextError = err instanceof Error ? err : new Error('Failed to delete image');
            setError(nextError);
            onError?.(nextError, 'delete');
            throw err;
        }
    };

    useEffect(() => {
        if (options.loadOnMount !== false) void loadImages();
    }, [loadImages, options.loadOnMount]);

    return { images, loading, error, setFavorite, publishSavedImage, deleteImage, refresh: loadImages };
}

// A changing or cleared ID invalidates the previous request, including a late read after deletion.
export function useArchiveImage(id: string | null, onError?: (error: Error) => void) {
    const [result, setResult] = useState<{ id: string; image: ArchiveImage | null } | null>(null);

    if (result && result.id !== id) setResult(null);

    useEffect(() => {
        if (!id) return;
        let cancelled = false;
        archiveStore.get(id).then((image) => {
            if (!cancelled) setResult({ id, image });
        }).catch((error) => {
            if (cancelled) return;
            setResult({ id, image: null });
            onError?.(error instanceof Error ? error : new Error('Failed to load image'));
        });
        return () => { cancelled = true; };
    }, [id, onError]);

    if (!id) return null;
    return result?.id === id ? result.image : undefined;
}
