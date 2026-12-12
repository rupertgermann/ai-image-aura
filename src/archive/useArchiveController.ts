import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocalStorage } from '../hooks/useLocalStorage';
import { filterArchiveImages } from '../hooks/useImageArchive';
import { archiveStore } from './ArchiveStore';
import type { ArchiveImage, ArchiveImageSummary } from '../db/types';

interface UseArchiveControllerOptions {
    active: boolean;
    images: ArchiveImageSummary[];
    onLoadError: (error: Error) => void;
    onDeleteImages: (ids: string[]) => Promise<void>;
    onEditImage: (image: ArchiveImage) => void;
    onCreateSimilar: (image: ArchiveImage) => Promise<void> | void;
}

export function useArchiveController({
    active,
    images,
    onLoadError,
    onDeleteImages,
    onEditImage,
    onCreateSimilar,
}: UseArchiveControllerOptions) {
    const [search, setSearch] = useLocalStorage('archive_search', '');
    const [favoritesOnly, setFavoritesOnly] = useLocalStorage('archive_favorites_only', false);
    const filteredImages = useMemo(() => filterArchiveImages(images, { search, favoritesOnly }), [images, search, favoritesOnly]);
    const [selectedIdsState, setSelectedIdsState] = useState<Set<string>>(new Set());
    const [detail, setDetail] = useState<ArchiveImage | null>(null);
    const openRequest = useRef(0);
    useLayoutEffect(() => {
        if (!active) openRequest.current++;
    }, [active]);
    const [pendingDeleteIds, setPendingDeleteIds] = useState<string[]>([]);
    const imageIds = useMemo(() => new Set(images.map((image) => image.id)), [images]);

    const selectedIds = useMemo(
        () => new Set(Array.from(selectedIdsState).filter((id) => imageIds.has(id))),
        [imageIds, selectedIdsState],
    );

    const summary = detail && images.find((image) => image.id === detail.id);
    const selectedImage = detail && summary ? { ...detail, favorite: summary.favorite } : null;

    const toggleSelection = (id: string) => {
        setSelectedIdsState((currentSelectedIds) => {
            const nextSelectedIds = new Set(currentSelectedIds);

            if (nextSelectedIds.has(id)) {
                nextSelectedIds.delete(id);
            } else {
                nextSelectedIds.add(id);
            }

            return nextSelectedIds;
        });
    };

    const clearSelection = () => {
        setSelectedIdsState(new Set());
    };

    const toggleSelectAll = (ids: string[]) => {
        const nextIds = ids.filter(Boolean);
        if (nextIds.length === 0) {
            return;
        }

        setSelectedIdsState((currentSelectedIds) => {
            const areAllSelected = nextIds.every((id) => currentSelectedIds.has(id));

            if (areAllSelected) {
                const remainingSelectedIds = new Set(currentSelectedIds);
                nextIds.forEach((id) => remainingSelectedIds.delete(id));
                return remainingSelectedIds;
            }

            const mergedSelectedIds = new Set(currentSelectedIds);
            nextIds.forEach((id) => mergedSelectedIds.add(id));
            return mergedSelectedIds;
        });
    };

    const closeImage = () => {
        openRequest.current++;
        setDetail(null);
    };

    const editImage = (image: ArchiveImage) => {
        closeImage();
        onEditImage(image);
    };

    const openImage = async ({ id }: ArchiveImageSummary, edit = false) => {
        const request = ++openRequest.current;
        try {
            const image = await archiveStore.get(id);
            if (request !== openRequest.current) return;
            if (!image) throw new Error('Archive image no longer exists');
            if (edit) editImage(image);
            else setDetail(image);
        } catch (error) {
            if (request === openRequest.current) {
                onLoadError(error instanceof Error ? error : new Error('Failed to load image'));
            }
        }
    };

    const createSimilar = async () => {
        if (!selectedImage) {
            return;
        }

        closeImage();
        await onCreateSimilar(selectedImage);
    };

    const requestDelete = (ids: string[]) => {
        const nextIds = Array.from(new Set(ids.filter(Boolean)));
        if (nextIds.length === 0) {
            return;
        }

        openRequest.current++;
        setPendingDeleteIds(nextIds);
    };

    const confirmDelete = async () => {
        if (pendingDeleteIds.length === 0) {
            return;
        }

        const idsToDelete = pendingDeleteIds;
        await onDeleteImages(idsToDelete);

        setPendingDeleteIds([]);
        setSelectedIdsState((currentSelectedIds) => {
            const remainingSelectedIds = new Set(currentSelectedIds);
            idsToDelete.forEach((id) => remainingSelectedIds.delete(id));
            return remainingSelectedIds;
        });

        if (selectedImage && idsToDelete.includes(selectedImage.id)) {
            closeImage();
        }
    };

    const cancelDelete = () => {
        setPendingDeleteIds([]);
    };

    const showPreviousImage = () => {
        if (!selectedImage) {
            return;
        }

        const currentIndex = filteredImages.findIndex((image) => image.id === selectedImage.id);
        if (currentIndex > 0) {
            void openImage(filteredImages[currentIndex - 1]);
        }
    };

    const showNextImage = () => {
        if (!selectedImage) {
            return;
        }

        const currentIndex = filteredImages.findIndex((image) => image.id === selectedImage.id);
        if (currentIndex >= 0 && currentIndex < filteredImages.length - 1) {
            void openImage(filteredImages[currentIndex + 1]);
        }
    };

    return {
        hasPreviousImage: !!selectedImage && filteredImages.findIndex((image) => image.id === selectedImage.id) > 0,
        hasNextImage: !!selectedImage && filteredImages.some((image, index) => image.id === selectedImage.id && index < filteredImages.length - 1),
        filteredImages, search, setSearch, favoritesOnly, setFavoritesOnly,
        selectedIds,
        selectedImage,
        pendingDeleteIds,
        toggleSelection,
        clearSelection,
        toggleSelectAll,
        openImage,
        closeImage,
        editImage,
        createSimilar,
        requestDelete,
        confirmDelete,
        cancelDelete,
        showPreviousImage,
        showNextImage,
    };
}
