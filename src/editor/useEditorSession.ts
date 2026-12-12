import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import type { ArchiveImage, ArchiveLayerBlendMode, ArchiveShapeLayer, ArchiveSvgLayer } from '../db/types';
import { draftRevision, loadEditorDraft, saveEditorDraft } from './editorDraftStorage';
import { moveAt, useReferenceImageCollection } from '../references/useReferenceImageCollection';
import { fileToDataURL, readImageSize } from '../utils/file';
import { hasSameLayerContent, prepareLayerContent } from './layerContent';
import { validateSvgLayerSource } from './svgLayerSource';
import {
    addShapeLayer,
    addTextLayer,
    addUploadedLayer,
    appendLayer,
    createEditorDraft,
    createSvgLayer,
    DEFAULT_ADJUSTMENTS,
    deleteLayers,
    duplicateLayers,
    getEditableLayerIds,
    hasAdjustments,
    moveLayer,
    nudgeLayers,
    pushHistory,
    reorderLayer,
    repairEditorDraftForImage,
    redoHistory,
    transformLayer,
    undoHistory,
    updateLayer,
    updateShapeLayer,
    updateTextLayer,
    type EditorAdjustments,
    type EditorDraft,
    type LayerHistoryState,
    type LayerTransform,
    type ShapeLayerProperties,
    type TextLayerProperties,
} from './layers';

export type EffectTarget = 'composition' | 'layer';

export function useEditorSession(image: ArchiveImage | null, effectTarget: EffectTarget) {
    const adjustmentGesture = useRef<'idle' | 'start' | 'active'>('idle');
    const sessionKey = image?.id ?? 'default';
    const savedDraft = useMemo(() => image ? createEditorDraft(image) : null, [image]);
    const [history, setHistory] = useState<LayerHistoryState | null>(null);
    const [draftLoading, setDraftLoading] = useState(true);
    const [draftError, setDraftError] = useState<string | null>(null);
    const [editError, setEditError] = useState<string | null>(null);
    const [importing, setImporting] = useState(false);
    const pendingImports = useRef(0);
    const hasPendingImports = useCallback(() => pendingImports.current > 0, []);
    const latestDraft = useRef<EditorDraft | null>(null);
    const sessionRevision = useRef(0);
    // If autosave fails, cleanup must still target the last draft that reached storage.
    const storedRevision = useRef<string | Promise<string>>('legacy');
    const getStoredRevision = useCallback(() => storedRevision.current, []);
    const restoreDraft = useEffectEvent((persisted: EditorDraft | null) => {
        storedRevision.current = draftRevision(persisted);
        const next = image && persisted ? repairEditorDraftForImage(persisted, image) : savedDraft;
        latestDraft.current = next;
        setHistory(next ? { past: [], present: next, future: [] } : null);
        setDraftLoading(false);
        setImporting(false);
    });
    useEffect(() => {
        let cancelled = false;
        sessionRevision.current += 1;
        pendingImports.current = 0;
        latestDraft.current = null;
        loadEditorDraft(sessionKey).then((persisted) => {
            if (!cancelled) restoreDraft(persisted);
        }).catch(() => {
            if (!cancelled) {
                setDraftError('Could not restore your draft. Your saved archive image is still available.');
                restoreDraft(null);
            }
        });
        return () => { cancelled = true; sessionRevision.current += 1; latestDraft.current = null; };
    }, [sessionKey]);
    const persistDraft = useCallback((next: EditorDraft) => {
        const previous = storedRevision.current;
        const revision = crypto.randomUUID();
        storedRevision.current = saveEditorDraft(sessionKey, { ...next, draftRevision: revision }).then(() => {
            setDraftError(null);
            return revision;
        }).catch(() => {
            setDraftError('Your draft could not be stored. Save to the archive before leaving this page.');
            return previous;
        });
    }, [sessionKey]);
    const draft = history?.present ?? savedDraft;
    const referenceCollection = useReferenceImageCollection({ initialDataUrls: draft?.references ?? image?.references });
    const replaceReferenceDataUrls = referenceCollection.replaceWithDataUrls;
    const makeId = useCallback(() => crypto.randomUUID(), []);
    const stackChanged = useMemo(() => !equalLayerStacks(draft?.layerStack, savedDraft?.layerStack), [draft?.layerStack, savedDraft?.layerStack]);
    const referencesChanged = useMemo(() => !equalReferences(draft?.references ?? [], savedDraft?.references ?? []), [draft?.references, savedDraft?.references]);
    const isDirty = !draftLoading && !!draft && !!savedDraft
        && (stackChanged || referencesChanged || !equalAdjustments(draft.adjustments, savedDraft.adjustments));
    const effectLayer = draft?.selectedLayerIds.length === 1
        ? draft.layerStack.layers.find((layer) => layer.id === draft.primarySelectedLayerId)
        : undefined;
    const canEditEffects = effectTarget === 'composition' || (!!effectLayer && (effectLayer.kind === 'base' || !effectLayer.locked));
    const adjustments = draft?.adjustments ?? DEFAULT_ADJUSTMENTS;
    const targetAdjustments = effectTarget === 'composition' ? adjustments : effectLayer?.adjustments ?? DEFAULT_ADJUSTMENTS;

    const commitDraft = useCallback((nextDraft: EditorDraft, recordHistory = true) => {
        if (draftLoading) return;
        setEditError(null);
        latestDraft.current = nextDraft;
        setHistory((current) => {
            if (!current) {
                return { past: [], present: nextDraft, future: [] };
            }

            return recordHistory ? pushHistory(current, nextDraft) : { ...current, present: nextDraft };
        });
        if (adjustmentGesture.current !== 'active') persistDraft(nextDraft);
    }, [draftLoading, persistDraft]);
    const isCurrentDraft = useCallback((expected: EditorDraft) => latestDraft.current === expected, []);

    const updateAdjustments = (patch: Partial<EditorAdjustments>) => {
        if (!draft || !canEditEffects) {
            return;
        }

        const next = { ...targetAdjustments, ...patch };
        if (next.brightness === targetAdjustments.brightness && next.contrast === targetAdjustments.contrast
            && next.saturation === targetAdjustments.saturation && next.filter === targetAdjustments.filter) return;

        // One undo step per slider drag; keyboard changes remain individual steps.
        const recordHistory = adjustmentGesture.current !== 'active';
        if (adjustmentGesture.current !== 'idle') adjustmentGesture.current = 'active';
        if (effectTarget === 'composition') {
            commitDraft({ ...draft, adjustments: next }, recordHistory);
        } else {
            const layers = draft.layerStack.layers.map((layer) => layer.id === effectLayer?.id
                ? { ...layer, adjustments: hasAdjustments(next) ? next : undefined }
                : layer);
            commitDraft({ ...draft, layerStack: { ...draft.layerStack, layers } }, recordHistory);
        }
    };

    const addLayerFiles = useCallback(async (files: File[]) => {
        if (!draft || files.length === 0) {
            return;
        }

        const revision = sessionRevision.current;
        pendingImports.current += 1;
        setImporting(true);
        try {
            const uploads: (ArchiveSvgLayer | { dataUrl: string; imageSize: Awaited<ReturnType<typeof readImageSize>>; name: string })[] = [];
            for (const file of files) {
                if (file.type.split(';', 1)[0] === 'image/svg+xml' || /\.svg$/i.test(file.name)) {
                    uploads.push(await prepareSvgUpload(file, draft.layerStack, makeId()));
                    continue;
                }
                const dataUrl = await fileToDataURL(file);
                uploads.push({ dataUrl, imageSize: await readImageSize(dataUrl), name: file.name || 'Uploaded layer' });
            }
            if (revision !== sessionRevision.current || !latestDraft.current) return;

            let nextDraft = latestDraft.current;
            for (const upload of uploads) {
                const result = 'dataUrl' in upload
                    ? addUploadedLayer(nextDraft.layerStack, upload.dataUrl, makeId, upload.name, upload.imageSize)
                    : appendLayer(nextDraft.layerStack, upload);
                nextDraft = {
                    ...nextDraft,
                    layerStack: result.layerStack,
                    selectedLayerIds: [result.layerId],
                    primarySelectedLayerId: result.layerId,
                };
            }

            commitDraft(nextDraft);
        } catch (error: unknown) {
            if (revision === sessionRevision.current) setEditError(error instanceof Error ? error.message : 'Could not import image layers.');
        } finally {
            if (revision === sessionRevision.current) {
                pendingImports.current -= 1;
                setImporting(pendingImports.current > 0);
            }
        }
    }, [commitDraft, draft, makeId]);

    const selectLayer = useCallback((layerId: string, additive = false) => {
        if (!draft) {
            return;
        }

        const alreadySelected = draft.selectedLayerIds.includes(layerId);
        const selectedLayerIds = additive
            ? alreadySelected
                ? draft.selectedLayerIds.filter((id) => id !== layerId)
                : [...draft.selectedLayerIds, layerId]
            : [layerId];
        const primarySelectedLayerId = alreadySelected && additive
            ? selectedLayerIds.includes(draft.primarySelectedLayerId ?? '')
                ? draft.primarySelectedLayerId
                : selectedLayerIds.at(-1) ?? null
            : layerId;

        commitDraft({
            ...draft,
            selectedLayerIds,
            primarySelectedLayerId,
        }, false);
    }, [commitDraft, draft]);

    const mutateLayerStack = useCallback((
        nextLayerStack: EditorDraft['layerStack'],
        nextSelection?: string[],
        pendingAiTransforms = draft?.pendingAiTransforms,
    ) => {
        if (!draft || nextLayerStack === draft.layerStack) {
            return;
        }

        const selectedLayerIds = nextSelection ?? draft.selectedLayerIds.filter((id) => nextLayerStack.layers.some((layer) => layer.id === id));
        const primarySelectedLayerId = nextSelection
            ? selectedLayerIds[0] ?? null
            : selectedLayerIds.includes(draft.primarySelectedLayerId ?? '')
                ? draft.primarySelectedLayerId
                : selectedLayerIds[0] ?? null;

        commitDraft({
            ...draft,
            layerStack: nextLayerStack,
            pendingAiTransforms,
            selectedLayerIds,
            primarySelectedLayerId,
        });
    }, [commitDraft, draft]);

    const tryLayerEdit = (edit: () => void) => {
        try {
            edit();
        } catch (error: unknown) {
            setEditError(error instanceof Error ? error.message : 'Could not update the layer.');
        }
    };

    const undo = useCallback(() => {
        if (!history) return;
        const next = undoHistory(history);
        latestDraft.current = next.present;
        setHistory(next);
        persistDraft(next.present);
    }, [history, persistDraft]);

    const redo = useCallback(() => {
        if (!history) return;
        const next = redoHistory(history);
        latestDraft.current = next.present;
        setHistory(next);
        persistDraft(next.present);
    }, [history, persistDraft]);

    const revertDraft = useCallback(() => {
        if (!savedDraft) {
            return;
        }

        commitDraft(savedDraft);
    }, [savedDraft, commitDraft]);

    useEffect(() => {
        if (!isDirty) {
            return undefined;
        }

        const handleBeforeUnload = (event: BeforeUnloadEvent) => {
            event.preventDefault();
            event.returnValue = '';
        };

        window.addEventListener('beforeunload', handleBeforeUnload);
        return () => window.removeEventListener('beforeunload', handleBeforeUnload);
    }, [isDirty]);

    useEffect(() => {
        replaceReferenceDataUrls(draft?.references ?? []);
    }, [draft?.references, replaceReferenceDataUrls]);

    const addReferenceFiles = useCallback(async (files: File[]) => {
        if (!draft || files.length === 0) {
            return;
        }

        const revision = sessionRevision.current;
        pendingImports.current += 1;
        setImporting(true);
        try {
            const dataUrls = await Promise.all(files.map((file) => fileToDataURL(file)));
            if (revision !== sessionRevision.current || !latestDraft.current) return;

            const current = latestDraft.current;
            commitDraft({ ...current, references: [...current.references, ...dataUrls] });
        } catch (error: unknown) {
            if (revision === sessionRevision.current) setEditError(error instanceof Error ? error.message : 'Could not import reference images.');
        } finally {
            if (revision === sessionRevision.current) {
                pendingImports.current -= 1;
                setImporting(pendingImports.current > 0);
            }
        }
    }, [commitDraft, draft]);

    const removeReferenceAt = useCallback((index: number) => {
        if (!draft) {
            return;
        }

        commitDraft({ ...draft, references: draft.references.filter((_, currentIndex) => currentIndex !== index) });
    }, [commitDraft, draft]);
    const moveReference = useCallback((from: number, to: number) => {
        const current = latestDraft.current;
        if (!current) return;
        const references = moveAt(current.references, from, to);
        if (references !== current.references) commitDraft({ ...current, references });
    }, [commitDraft]);
    const restoreReferences = useCallback((references: string[]) => {
        const current = latestDraft.current;
        if (current && !equalReferences(current.references, references)) {
            commitDraft({ ...current, references }, false);
        }
    }, [commitDraft]);

    const selectLayers = useCallback((selectedLayerIds: string[]) => {
        if (!draft) {
            return;
        }

        commitDraft({
            ...draft,
            selectedLayerIds,
            primarySelectedLayerId: selectedLayerIds.at(-1) ?? null,
        }, false);
    }, [commitDraft, draft]);

    return {
        beginAdjustment: () => { adjustmentGesture.current = 'start'; },
        endAdjustment: () => {
            if (adjustmentGesture.current === 'active' && latestDraft.current) persistDraft(latestDraft.current);
            adjustmentGesture.current = 'idle';
        },
        draftLoading,
        importing,
        hasPendingImports,
        getStoredRevision,
        draftError: editError ?? draftError,
        draft,
        layerStack: draft?.layerStack ?? null,
        selectedLayerIds: draft?.selectedLayerIds ?? [],
        primarySelectedLayerId: draft?.primarySelectedLayerId ?? null,
        effectLayer,
        canEditEffects,
        targetAdjustments,
        setBrightness: (value: number) => updateAdjustments({ brightness: value }),
        setContrast: (value: number) => updateAdjustments({ contrast: value }),
        setSaturation: (value: number) => updateAdjustments({ saturation: value }),
        setFilter: (value: string) => updateAdjustments({ filter: value }),
        adjustments,
        referenceImages: referenceCollection.files,
        referencePreviews: referenceCollection.previews,
        addReferenceFiles,
        removeReferenceAt,
        moveReference,
        restoreReferences,
        addLayerFiles,
        addTextLayer: () => tryLayerEdit(() => {
            if (!draft) return;
            const { layerStack, layerId } = addTextLayer(draft.layerStack, makeId);
            mutateLayerStack(layerStack, [layerId]);
        }),
        addShapeLayer: (shape: ArchiveShapeLayer['shape']) => {
            if (!draft) return;
            const { layerStack, layerId } = addShapeLayer(draft.layerStack, makeId, shape);
            mutateLayerStack(layerStack, [layerId]);
        },
        editTextLayer: (layerId: string, patch: Partial<TextLayerProperties>) => tryLayerEdit(() => {
            if (draft) mutateLayerStack(updateTextLayer(draft.layerStack, layerId, patch));
        }),
        editShapeLayer: (layerId: string, patch: Partial<ShapeLayerProperties>) => tryLayerEdit(() => {
            if (draft) mutateLayerStack(updateShapeLayer(draft.layerStack, layerId, patch));
        }),
        selectLayer,
        selectLayers,
        clearSelection: () => selectLayers([]),
        renameLayer: (layerId: string, name: string) => draft && mutateLayerStack(updateLayer(draft.layerStack, layerId, { name })),
        setLayerVisible: (layerId: string, visible: boolean) => draft && mutateLayerStack(updateLayer(draft.layerStack, layerId, { visible })),
        setLayerOpacity: (layerId: string, opacity: number) => draft && mutateLayerStack(updateLayer(draft.layerStack, layerId, { opacity })),
        setLayerLocked: (layerId: string, locked: boolean) => draft && mutateLayerStack(updateLayer(draft.layerStack, layerId, { locked })),
        setLayerBlendMode: (layerId: string, blendMode: ArchiveLayerBlendMode) => draft && mutateLayerStack(updateLayer(draft.layerStack, layerId, { blendMode })),
        reorderLayerTo: (layerId: string, targetIndex: number) => {
            if (!draft) return;
            const nextLayerStack = reorderLayer(draft.layerStack, layerId, targetIndex);
            if (nextLayerStack === draft.layerStack) return;
            mutateLayerStack(nextLayerStack);
        },
        nudgeSelectedLayers: (dx: number, dy: number) => {
            if (!draft) return;
            const nextLayerStack = nudgeLayers(draft.layerStack, draft.selectedLayerIds, dx, dy);
            if (nextLayerStack === draft.layerStack) return;
            mutateLayerStack(nextLayerStack);
        },
        updateLayerTransform: (layerId: string, patch: LayerTransform) => tryLayerEdit(() => {
            if (draft) mutateLayerStack(transformLayer(draft.layerStack, layerId, patch));
        }),
        duplicateSelectedLayers: () => {
            if (!draft) return;
            const editableLayerIds = getEditableLayerIds(draft.layerStack, draft.selectedLayerIds);
            if (!editableLayerIds.length) return;
            const result = duplicateLayers(draft.layerStack, editableLayerIds, makeId);
            const transforms = draft.pendingAiTransforms?.map((edit) => {
                const copies = edit.resultLayerIds.flatMap((id) => result.copyIds.get(id) ?? []);
                return copies.length ? { ...edit, resultLayerIds: [...edit.resultLayerIds, ...copies] } : edit;
            });
            mutateLayerStack(result.layerStack, result.duplicatedIds, transforms);
        },
        deleteSelectedLayers: () => {
            if (!draft) return;
            const editableLayerIds = getEditableLayerIds(draft.layerStack, draft.selectedLayerIds);
            if (!editableLayerIds.length) return;
            const remaining = deleteLayers(draft.layerStack, editableLayerIds);
            // Keep the original result identity while a copy survives, even if another tab saves the original.
            const transforms = draft.pendingAiTransforms?.filter(edit =>
                remaining.layers.some(layer => edit.resultLayerIds.includes(layer.id)));
            mutateLayerStack(remaining, undefined, transforms);
        },
        moveSelectedLayer: (direction: -1 | 1) => {
            if (!draft?.primarySelectedLayerId) return;
            const nextLayerStack = moveLayer(draft.layerStack, draft.primarySelectedLayerId, direction);
            if (nextLayerStack === draft.layerStack) return;
            mutateLayerStack(nextLayerStack);
        },
        commitDraft,
        isCurrentDraft,
        undo,
        redo,
        canUndo: !!history?.past.length,
        canRedo: !!history?.future.length,
        isDirty,
        revertDraft,
        resetAdjustments: () => updateAdjustments(DEFAULT_ADJUSTMENTS),
    };
}

export function equalReferences(first: readonly string[], second: readonly string[]) {
    return first === second || (first.length === second.length && first.every((reference, index) => reference === second[index]));
}

function equalLayerStacks(first: EditorDraft['layerStack'] | undefined, second: EditorDraft['layerStack'] | undefined) {
    if (first === second) return true;
    if (!first || !second || first.canvasWidth !== second.canvasWidth || first.canvasHeight !== second.canvasHeight
        || !equalAdjustments(first.adjustments, second.adjustments) || first.layers.length !== second.layers.length) return false;

    return first.layers.every((layer, index) => {
        const other = second.layers[index];
        return layer === other || (layer.id === other.id && layer.kind === other.kind && layer.name === other.name
            && layer.x === other.x && layer.y === other.y && layer.width === other.width && layer.height === other.height
            && layer.rotation === other.rotation && layer.opacity === other.opacity && layer.blendMode === other.blendMode
            && layer.visible === other.visible && layer.locked === other.locked
            && equalAdjustments(layer.adjustments, other.adjustments) && hasSameLayerContent(layer, other));
    });
}

function equalAdjustments(first: EditorAdjustments | undefined, second: EditorAdjustments | undefined) {
    return first === second || (!!first && !!second && first.brightness === second.brightness
        && first.contrast === second.contrast && first.saturation === second.saturation && first.filter === second.filter);
}

async function prepareSvgUpload(file: File, layerStack: EditorDraft['layerStack'], id: string): Promise<ArchiveSvgLayer> {
    const name = file.name || 'SVG layer';
    try {
        const svgSource = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
        const size = validateSvgLayerSource(svgSource);
        const layer = createSvgLayer(layerStack, { id, name, svgSource, size });
        await prepareLayerContent(layer);
        return layer;
    } catch (error: unknown) {
        const detail = error instanceof Error ? ` ${error.message}` : '';
        throw new Error(`Could not import SVG “${name}”.${detail}`, { cause: error });
    }
}
