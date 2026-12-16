import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useArchiveController } from '../archive/useArchiveController';
import { recoverArchiveMetadataFromManifests, type ArchiveManifestRecoverySummary } from '../archive/recoverArchiveMetadata';
import { archiveStore } from '../archive/ArchiveStore';
import type { ArchiveImage, ArchiveImageSummary } from '../db/types';
import { generateSessionStore, transferSimilarFromArchive } from '../generate-session/GenerateSession';
import { useAppNotifications } from './useAppNotifications';
import { useAppPreferences } from './useAppPreferences';
import { useArchiveImage, useImageArchive } from '../hooks/useImageArchive';
import { useLocalStorage } from '../hooks/useLocalStorage';
import { archiveDatabase, initializeAuraPersistence } from '../db/AuraPersistence';
import { saveArchiveImage, type EditorSaveContext, type GenerationSaveRequest } from '../archive/saveArchiveImage';
import { clearEditorDraft } from '../editor/editorDraftStorage';
import { lineageStore } from '../lineage/LineageStore';
import { createLineageNavigator } from '../lineage/LineageNavigator';
import type { EditorReplay } from '../lineage/replayLineageStep';
import { browserCompletionNotificationPort, type CompletionNotificationReadiness } from './CompletionNotificationPort';
import { useLocalImageModels } from './useLocalImageModels';

function recoveryMessage(summary: ArchiveManifestRecoverySummary) {
    const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;
    const records = (images: number, steps: number, adjective = '') => [
        images && count(images, adjective + 'image'), steps && count(steps, adjective + 'history step'),
    ].filter(Boolean).join(' and ');
    const restored = records(summary.restoredImages, summary.restoredLineageSteps);
    const kept = records(summary.conflictingImageIds.length, summary.conflictingStepIds.length, 'local ');
    const skipped = summary.skippedMissingImageBlobs.length;
    let message = restored ? `Restored ${restored}.` : 'No records restored.';
    if (kept) message += ` Kept ${kept}.`;
    if (skipped) message += ` Skipped ${count(skipped, 'image')} with no local file.`;
    return message;
}

export function useAppController() {
    const {
        currentView,
        apiKey,
        googleApiKey,
        localServerUrl,
        localReasoning,
        completionNotificationsEnabled,
        changeView,
        getCredential,
        updateApiKey,
        updateGoogleApiKey,
        updateLocalServerUrl,
        updateLocalReasoning,
        updateCompletionNotificationsEnabled,
    } = useAppPreferences();
    const { models: localImageModels, refresh: testLocalImageConnection } = useLocalImageModels(getCredential('local'));
    const { toasts, addToast, removeToast, notifyError } = useAppNotifications();
    const handleArchiveError = useCallback((error: Error, operation: 'load' | 'save' | 'delete') => {
        if (error !== archiveDatabase.getFailure()) notifyError(error, `Archive ${operation} failed`);
    }, [notifyError]);
    const [params] = useState(() => new URLSearchParams(globalThis.location?.search));
    const archiveManifestUrl = params.get('archiveManifest');
    const { images, loading: archiveLoading, error: archiveError, setFavorite, publishSavedImage, deleteImage, refresh } = useImageArchive({
        onError: handleArchiveError,
        // A saved Editor selection must open the recovered artwork, never a transient placeholder.
        loadOnMount: !archiveManifestUrl,
    });
    const [generateTransferKey, setGenerateTransferKey] = useState(0);
    const [generateStatus, setGenerateStatus] = useState<{ busy: boolean; unsaved: boolean | null }>({ busy: true, unsaved: null });
    const [pendingAction, setPendingAction] = useState<{ perform: () => void | Promise<void>; clear: boolean } | null>(null);
    const [transferring, setTransferring] = useState(false);
    const [editorBusy, setEditorBusy] = useState(false);
    const [editingImageOverride, setEditingImage] = useState<ArchiveImage | null>(null);
    const [savedEditorImageId, setSavedEditorImageId] = useLocalStorage<string | null>('editor_image_id', null);
    const onLoadError = useCallback((error: Error) => handleArchiveError(error, 'load'), [handleArchiveError]);
    const restoreId = !editingImageOverride && images.some((image) => image.id === savedEditorImageId) ? savedEditorImageId : null;
    const restoredImage = useArchiveImage(restoreId, onLoadError);
    const editingImage = editingImageOverride ?? restoredImage ?? null;
    const [editorLineageSource, setEditorLineageSource] = useLocalStorage<{ archiveImageId: string; stepId: string } | null>('editor_lineage_source', null);
    const [editorReplay, setEditorReplay] = useState<EditorReplay | null>(null);
    const [completionNotificationReadiness, setCompletionNotificationReadiness] = useState<CompletionNotificationReadiness>(
        () => browserCompletionNotificationPort.getReadiness(),
    );
    const recoveryStartedRef = useRef(false);

    useEffect(() => {
        // ArchiveStorageWarning stays visible even when the failed operation was a background check.
        const timer = window.setInterval(() => {
            archiveDatabase.check().catch(() => window.clearInterval(timer));
        }, 180_000);
        initializeAuraPersistence().catch(() => window.clearInterval(timer));
        return () => window.clearInterval(timer);
    }, []);

    useEffect(() => {
        if (recoveryStartedRef.current) {
            return;
        }

        if (!archiveManifestUrl) {
            return;
        }

        recoveryStartedRef.current = true;
        const lineageManifestUrl = params.get('lineageManifest');

        const loadManifest = async (url: string) => {
            const response = await fetch(url);
            if (!response.ok) {
                throw new Error(`Failed to load ${url}`);
            }

            return response.json() as Promise<unknown>;
        };

        async function recover() {
            try {
                const [archiveManifest, lineageManifest] = await Promise.all([
                    loadManifest(archiveManifestUrl!),
                    lineageManifestUrl ? loadManifest(lineageManifestUrl) : Promise.resolve(undefined),
                ]);
                const summary = await recoverArchiveMetadataFromManifests(archiveManifest, lineageManifest);

                await refresh();
                addToast(recoveryMessage(summary), summary.restoredImages || summary.restoredLineageSteps ? 'success' : 'info');
                window.history.replaceState(null, '', `${window.location.pathname}${window.location.hash}`);
            } catch (error) {
                notifyError(error, 'Archive metadata recovery failed');
                await refresh();
            }
        }

        void recover();
    }, [addToast, archiveManifestUrl, notifyError, params, refresh]);

    const saveImage = useCallback(async (request: GenerationSaveRequest) => {
        const savedImage = await saveArchiveImage(request);
        publishSavedImage(savedImage);
        addToast('Image saved to archive', 'success');
        return savedImage;
    }, [addToast, publishSavedImage]);

    const changeCompletionNotificationsEnabled = useCallback(async (enabled: boolean) => {
        if (!enabled) {
            updateCompletionNotificationsEnabled(false);
            setCompletionNotificationReadiness(browserCompletionNotificationPort.getReadiness());
            return;
        }

        const readiness = await browserCompletionNotificationPort.requestPermission();
        setCompletionNotificationReadiness(readiness);
        updateCompletionNotificationsEnabled(readiness === 'granted');

        if (readiness !== 'granted') {
            addToast('Browser notifications are not available', 'info');
        }
    }, [addToast, updateCompletionNotificationsEnabled]);

    const deleteImages = useCallback(async (ids: string[]) => {
        const deletedIds: string[] = [];
        for (const id of ids) {
            try {
                await deleteImage(id);
            } catch (error) {
                // Keep the single-image retry dialog. The archive reports each bulk failure.
                if (ids.length === 1) throw error;
                continue;
            }

            deletedIds.push(id);
            if (savedEditorImageId === id) {
                setEditorBusy(false);
                setEditingImage(null);
                setSavedEditorImageId(null);
                setEditorReplay(null);
            }
            if (editorLineageSource?.archiveImageId === id) setEditorLineageSource(null);
            try {
                await clearEditorDraft(id);
            } catch {
                addToast('Image deleted, but its Editor draft could not be removed.', 'error');
            }
        }

        if (deletedIds.length < ids.length) {
            addToast(`Deleted ${deletedIds.length} of ${ids.length} images. The remaining images are still selected.`, 'error');
        } else {
            addToast(ids.length === 1 ? 'Image deleted permanently' : `${ids.length} images deleted permanently`, 'info');
        }
        return deletedIds;
    }, [addToast, deleteImage, editorLineageSource, savedEditorImageId, setEditorLineageSource, setSavedEditorImageId]);

    const toggleFavorite = useCallback(async (image: ArchiveImageSummary) => {
        const nextFavorite = !image.favorite;
        await setFavorite(image.id, nextFavorite);
        addToast(nextFavorite ? 'Added to favorites' : 'Removed from favorites', 'info');
    }, [setFavorite, addToast]);

    const editImage = useCallback((image: ArchiveImage) => {
        if (editorBusy) {
            addToast('Wait for the current edit to finish before opening another image.', 'info');
            return;
        }
        setEditingImage(image);
        setSavedEditorImageId(image.id);
        setEditorReplay(null);
        setEditorLineageSource(null);
        changeView('editor');
    }, [addToast, changeView, editorBusy, setEditorLineageSource, setSavedEditorImageId]);

    const handleSaveEditedImage = useCallback(async (updatedUrl: string, context: EditorSaveContext, draftRevision = 'legacy') => {
        if (!editingImage) {
            return;
        }

        const savedImage = await saveArchiveImage({
            kind: 'edit',
            sourceImage: editingImage,
            updatedUrl,
            context,
            parentStepId: editorLineageSource?.archiveImageId === editingImage.id ? editorLineageSource.stepId : null,
        });

        publishSavedImage(savedImage);
        setEditorLineageSource(null);

        if (savedImage.id !== editingImage.id) {
            // The original may have been deleted in another tab while this draft was open.
            await refresh();
            addToast('Image saved as a copy', 'success');
        } else {
            addToast('Changes saved', 'success');
            const imageId = savedImage.id;
            const cleanup = () => {
                void clearEditorDraft(imageId, draftRevision).catch(() => {
                    addToast('Your image is saved, but its Editor draft could not be removed.', 'error', {
                        label: 'Retry cleanup',
                        onClick: cleanup,
                    });
                });
            };
            cleanup();
        }

        changeView('archive');
        setEditorBusy(false);
        setEditingImage(null);
        setSavedEditorImageId(null);
        setEditorReplay(null);
    }, [addToast, changeView, editingImage, editorLineageSource, publishSavedImage, refresh, setEditorLineageSource, setSavedEditorImageId]);

    const replaceResults = useCallback((perform: () => void | Promise<void>, clear = false) => {
        if (generateStatus.unsaved === null) {
            addToast('Could not check your saved results. Reload before replacing them.', 'error');
            return;
        }
        if (generateStatus.unsaved) {
            setPendingAction({ perform, clear });
            return;
        }
        return perform();
    }, [addToast, generateStatus.unsaved]);

    const lineageNavigator = useMemo(() => createLineageNavigator({
        lineageStore,
        sessionStore: generateSessionStore,
        findImage: (id) => archiveStore.get(id),
    }), []);

    const requestGenerateTransfer = useCallback((source: ArchiveImage | string) => {
        if (generateStatus.busy) {
            addToast('Wait for the current generation to finish before loading another image.', 'info');
            return;
        }
        return replaceResults(async () => {
            setTransferring(true);
            try {
                if (typeof source === 'string') {
                    const outcome = await lineageNavigator.replayIntoGenerate(source);
                    if (outcome.status === 'unavailable') {
                        notifyError(new Error(outcome.reason), 'Replay unavailable');
                        return;
                    }
                    addToast('Lineage step loaded into Generate', 'info');
                } else {
                    await transferSimilarFromArchive(source, generateSessionStore, lineageStore);
                    addToast('Settings & references transferred', 'info');
                }
                setGenerateTransferKey((key) => key + 1);
                changeView('generate');
            } catch (error) {
                notifyError(error, typeof source === 'string' ? 'Failed to replay lineage step' : 'Failed to transfer image settings');
            } finally {
                setTransferring(false);
            }
        });
    }, [addToast, changeView, generateStatus.busy, lineageNavigator, notifyError, replaceResults]);

    const replayEditorFromLineageStep = useCallback(async (stepId: string) => {
        if (editorBusy) {
            addToast('Wait for the current edit to finish before replaying a step.', 'info');
            return;
        }
        try {
            const outcome = await lineageNavigator.replayIntoEditor(stepId);
            if (outcome.status === 'unavailable') {
                notifyError(new Error(outcome.reason), 'Replay unavailable');
                return;
            }
            setEditingImage(outcome.image);
            setSavedEditorImageId(outcome.image.id);
            setEditorReplay(outcome.replay);
            setEditorLineageSource({ archiveImageId: outcome.image.id, stepId });
            changeView('editor');
            addToast('Lineage step loaded into Editor', 'info');
        } catch (error) {
            notifyError(error, 'Failed to replay lineage step');
        }
    }, [addToast, changeView, editorBusy, lineageNavigator, notifyError, setEditorLineageSource, setSavedEditorImageId]);

    const forkFromLineageStep = useCallback(async (stepId: string) => {
        setTransferring(true);
        try {
            const outcome = await lineageNavigator.fork(stepId);
            if (outcome.status === 'unavailable') {
                notifyError(new Error(outcome.reason), 'Fork unavailable');
                return;
            }
            if (outcome.destination === 'generate') {
                await requestGenerateTransfer(stepId);
                return;
            }
            if (editorBusy) {
                addToast('Wait for the current edit to finish before forking a step.', 'info');
                return;
            }
            setEditingImage(outcome.image);
            setSavedEditorImageId(outcome.image.id);
            setEditorReplay(null);
            setEditorLineageSource({ archiveImageId: outcome.image.id, stepId });
            changeView('editor');
            addToast('Next Editor save will branch from this lineage step', 'info');
        } catch (error) {
            notifyError(error, 'Failed to fork from lineage step');
        } finally {
            setTransferring(false);
        }
    }, [addToast, changeView, editorBusy, lineageNavigator, notifyError, requestGenerateTransfer, setEditorLineageSource, setSavedEditorImageId]);

    const archiveController = useArchiveController({
        active: currentView === 'archive',
        images,
        onLoadError,
        onDeleteImages: deleteImages,
        onEditImage: editImage,
        onCreateSimilar: requestGenerateTransfer,
    });

    return {
        currentView,
        generateTransferKey,
        toasts,
        archiveController,
        changeView,
        removeToast,
        replayGenerateFromLineageStep: requestGenerateTransfer,
        transferring,
        unsavedResultsProps: {
            isOpen: pendingAction !== null,
            title: pendingAction?.clear ? 'Clear unsaved results?' : 'Replace unsaved results?',
            confirmText: pendingAction?.clear ? 'Clear results' : 'Continue',
            onCancel: () => setPendingAction(null),
            onConfirm: async () => {
                await pendingAction?.perform();
                setPendingAction(null);
            },
        },
        replayEditorFromLineageStep,
        forkFromLineageStep,
        generateViewProps: {
            isActive: currentView === 'generate',
            onStatusChange: setGenerateStatus,
            onReplaceResults: replaceResults,
            onOpenSettings: () => changeView('settings'),
            getProviderCredential: getCredential,
            localReasoning,
            localImageModels,
            onSaveImage: saveImage,
            completionNotificationsEnabled,
            completionNotificationPort: browserCompletionNotificationPort,
            isDocumentHidden: () => typeof document !== 'undefined' && document.hidden,
        },
        archiveViewProps: {
            images,
            filteredImages: archiveController.filteredImages,
            search: archiveController.search,
            onSearchChange: archiveController.setSearch,
            favoritesOnly: archiveController.favoritesOnly,
            onFavoritesOnlyChange: archiveController.setFavoritesOnly,
            loading: archiveLoading,
            error: archiveError,
            onRetry: archiveError === archiveDatabase.getFailure() ? undefined : refresh,
            onOpenGenerate: () => changeView('generate'),
            selectedIds: archiveController.selectedIds,
            onDeleteImage: (id: string) => archiveController.requestDelete([id]),
            onEditImage: (image: ArchiveImageSummary) => archiveController.openImage(image, true),
            onLoadError,
            onOpenImage: archiveController.openImage,
            onToggleFavorite: toggleFavorite,
            onToggleSelection: archiveController.toggleSelection,
            onToggleSelectAll: archiveController.toggleSelectAll,
            onClearSelection: archiveController.clearSelection,
            onDeleteSelected: () => archiveController.requestDelete(Array.from(archiveController.selectedIds)),
            onBulkDownloadError: (error: Error) => notifyError(error, 'Failed to export archive ZIP'),
        },
        editorViewProps: {
            onBusyChange: setEditorBusy,
            onOpenArchive: () => changeView('archive'),
            onOpenSettings: () => changeView('settings'),
            image: editingImage,
            replay: editorReplay,
            getProviderCredential: getCredential,
            localImageModels,
            localReasoning,
            onSave: handleSaveEditedImage,
        },
        settingsViewProps: {
            onOpenGenerate: () => changeView('generate'),
            apiKey,
            googleApiKey,
            localServerUrl,
            localReasoning,
            testLocalImageConnection,
            completionNotificationsEnabled,
            completionNotificationReadiness,
            onApiKeyChange: updateApiKey,
            onGoogleApiKeyChange: updateGoogleApiKey,
            onLocalServerUrlChange: updateLocalServerUrl,
            onLocalReasoningChange: updateLocalReasoning,
            onCompletionNotificationsChange: changeCompletionNotificationsEnabled,
        },
    };
}
