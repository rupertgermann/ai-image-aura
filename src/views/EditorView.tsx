import Modal from '../components/Modal';
import Presence from '../components/Presence';
import ReferenceImageModal from '../components/ReferenceImageModal';
import React, { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Undo2, Redo2, Save, MoveHorizontal, Sliders, Palette, Sparkles, Loader2, X, Upload, Copy, Layers, RotateCcw, ChevronDown, ChevronLeft, ChevronRight, Paintbrush, Eraser } from 'lucide-react';
import type { ArchiveImage, ArchiveLayerStack } from '../db/types';
import { EditorCanvas } from '../editor/EditorCanvas';
import { LayerPanel } from '../editor/LayerPanel';
import { resolveEditorShortcut } from '../editor/shortcuts';
import { useEditorController, type SaveEditorImage } from '../editor/useEditorController';
import {
    IDEOGRAM_4_6_DEV_IMAGE_MODEL,
    LOCAL_PROVIDER,
    QWEN_IMAGE_LAYERED_IMAGE_MODEL,
    getProviderLabel,
    isImageModelSlug,
    isNewLocalImageModelSlug,
    resolveImageModelConfig,
    sanitizeImageModel,
    type ImageModelSlug,
    type Provider,
} from '../utils/openaiModels';
import { getImageModelUiChoices, imageModelSupportsEdit, imageModelSupportsTransformMask } from '../image-models/ImageModelControls';
import { getImageFilesFromClipboard } from '../references/clipboard';
import { getAiTransformReferenceWarning, renderAiTransformEditInput } from '../editor/aiTransform';
import { classifyTransformMaskCoverage } from '../editor/transformMask';
import { hasAdjustments, planAiTransformTarget, type EditorAdjustments, type EditorDraft } from '../editor/layers';
import { equalReferences, type EffectTarget } from '../editor/useEditorSession';
import { planLayerDecompositionTarget, type DecompositionTarget } from '../editor/layerDecomposition';
import { QWEN_LAYER_COUNTS } from '../image-workflow/ImageWorkflow';
import type { EditorReplay } from '../lineage/replayLineageStep';
import { useLocalStorage } from '../hooks/useLocalStorage';
import { isPreferredLocalFlux, useLocalImageModelRoute } from '../app/useLocalImageModels';
import { canSelectLocalImageModel, type LocalImageModelRoute } from '../local-images/LocalImageCapabilities';
import type { LocalReasoningConfig } from '../autopilot/localReasoningConfig';
import { validSamplingSteps, type LocalImageOptions } from '../local-images/LocalImageRun';
import { LocalImageRunCaption, LocalImageRunControls, LocalStepsField } from '../generate-session/LocalImageRunControls';

const FILTER_OPTIONS = {
    'none': 'Normal',
    'grayscale(100%)': 'B&W',
    'sepia(100%)': 'Sepia',
    'blur(5px)': 'Soft',
};

interface EditorViewProps {
    isActive: boolean;
    onBusyChange: (busy: boolean) => void;
    onOpenArchive: () => void;
    onOpenSettings: () => void;
    image: ArchiveImage | null;
    replay?: EditorReplay | null;
    localImageModels?: readonly LocalImageModelRoute[];
    localReasoning?: LocalReasoningConfig | null;
    getProviderCredential: (provider: Provider) => string | null;
    onSave: SaveEditorImage;
}

interface LoadedLocalReplay {
    request: EditorReplay;
    layerStack: ArchiveLayerStack;
    adjustments: EditorAdjustments;
    targetKey: string | null;
}

function getMaskTargetKey(imageId: string | undefined, draft: EditorDraft | null) {
    if (!draft) return null;
    const targetPlan = planAiTransformTarget(draft);
    return JSON.stringify([
        imageId,
        targetPlan.mode,
        targetPlan.targetBounds,
        draft.layerStack.layers.filter((layer) => targetPlan.targetLayerIds.includes(layer.id))
            .map(({ id, x, y, width, height, rotation }) => [id, x, y, width, height, rotation]),
    ]);
}

const EditorView: React.FC<EditorViewProps> = ({
    isActive, onBusyChange, image, replay, getProviderCredential, localImageModels, localReasoning, onSave, onOpenArchive, onOpenSettings,
}) => {
    const defaultModel = replay?.model ?? sanitizeImageModel(image?.model);
    const [aiEditModel, setAiEditModel] = useState<ImageModelSlug>(defaultModel);
    const [adjustmentsOpen, setAdjustmentsOpen] = useLocalStorage('editor_adjustments_open', true);
    const [filtersOpen, setFiltersOpen] = useLocalStorage('editor_filters_open', true);
    const [effectTarget, setEffectTarget] = useLocalStorage<EffectTarget>('editor_effect_target', 'composition');
    const [maskEditorOpen, setMaskEditorOpen] = useState(false);
    const [maskTargetUrl, setMaskTargetUrl] = useState<string | null>(null);
    const [maskLoading, setMaskLoading] = useState(false);
    const [maskError, setMaskError] = useState<string | null>(null);
    const [maskTool, setMaskTool] = useState<'brush' | 'eraser'>('brush');
    const [maskBrushSize, setMaskBrushSize] = useState(32);
    const [transformMaskFile, setTransformMaskFile] = useState<File | null>(null);
    const [requiresReplayMask, setRequiresReplayMask] = useState(Boolean(replay?.mask));
    const [localReplayDraft, setLocalReplayDraft] = useState<LoadedLocalReplay>();
    const [localOptions, setLocalOptions] = useState(replay?.localOptions);
    const [fluxBoxesText, setFluxBoxesText] = useState<string>();
    const [viewingReferenceIndex, setViewingReferenceIndex] = useState<number | null>(null);
    const [decompositionOpen, setDecompositionOpen] = useState(false);
    const [decompositionTarget, setDecompositionTarget] = useState<DecompositionTarget>('composition');
    const [layerCount, setLayerCount] = useState<number>(3);
    const [layerSteps, setLayerSteps] = useState<number>();
    const maskCanvasRef = useRef<HTMLCanvasElement>(null);
    const maskTargetKeyRef = useRef<string | null>(null);
    const maskOperationRef = useRef(0);
    const paintingMaskRef = useRef(false);
    const activeModel = resolveImageModelConfig(aiEditModel);
    const imageCredential = getProviderCredential(activeModel.provider);
    const localCredential = getProviderCredential(LOCAL_PROVIDER);
    const isNewLocalModel = isNewLocalImageModelSlug(aiEditModel);
    const editRoute = useLocalImageModelRoute({
        credential: imageCredential, model: aiEditModel, active: isActive && !!image && isNewLocalModel && activeModel.capabilities.edits,
    });
    const activeLocalRoute = editRoute.status === 'resolved' && editRoute.route.ready !== false ? editRoute.route : undefined;
    const supportsTransformMask = isNewLocalModel
        ? activeLocalRoute?.features.transformMask === true
        : imageModelSupportsTransformMask(aiEditModel);
    const canRunTransform = activeModel.capabilities.edits && (!isNewLocalModel || activeLocalRoute?.features.edits === true);
    const editRouteWarning = editRoute.status === 'error' ? editRoute.message
        : editRoute.status === 'resolved' && !canRunTransform
            ? editRoute.route.reason ?? `${activeModel.label} cannot edit on the configured local image server.`
            : !activeModel.capabilities.edits ? `${activeModel.label} does not support AI transforms. Choose an editing model.` : null;
    const editModelChoices = getImageModelUiChoices().filter(({ slug }) => imageModelSupportsEdit(slug)
        && (!isNewLocalImageModelSlug(slug) || localImageModels?.some((route) =>
            route.id === slug && canSelectLocalImageModel(route) && route.features.edits)));
    const layeredCatalogRoute = localImageModels?.find(({ id }) => id === QWEN_IMAGE_LAYERED_IMAGE_MODEL);
    const layeredRouteState = useLocalImageModelRoute({
        credential: localCredential, model: QWEN_IMAGE_LAYERED_IMAGE_MODEL, active: isActive && decompositionOpen && !!layeredCatalogRoute,
    });
    const layeredRoute = layeredRouteState.status === 'resolved' ? layeredRouteState.route : undefined;
    const waitingForReplayMask = requiresReplayMask && (!supportsTransformMask || !transformMaskFile);
    const unsupportedPaintedMask = !!transformMaskFile && !supportsTransformMask;
    const replayMaskWarning = replay?.mask?.image === null
        ? 'The saved mask is missing. Paint a new mask or continue without one.'
        : 'Paint a mask or choose to continue without one.';
    const maskStatus = maskError ?? (waitingForReplayMask ? replayMaskWarning
        : unsupportedPaintedMask && editRoute.status !== 'checking' ? 'Choose a runtime with verified painted masks or clear this mask.' : null);
    const {
        draftLoading,
        importing,
        draftError,
        beginAdjustment,
        endAdjustment,
        effectLayer,
        canEditEffects,
        targetAdjustments,
        setBrightness,
        setContrast,
        setSaturation,
        setFilter,
        adjustments,
        draft,
        layerStack,
        selectedLayerIds,
        primarySelectedLayerId,
        referenceImages,
        referencePreviews,
        addReferenceFiles,
        removeReferenceAt,
        moveReference,
        restoreReferences,
        addLayerFiles,
        addTextLayer,
        addShapeLayer,
        editTextLayer,
        editShapeLayer,
        selectLayer,
        selectLayers,
        clearSelection,
        renameLayer,
        setLayerVisible,
        setLayerOpacity,
        setLayerLocked,
        setLayerBlendMode,
        reorderLayerTo,
        nudgeSelectedLayers,
        updateLayerTransform,
        duplicateSelectedLayers,
        deleteSelectedLayers,
        moveSelectedLayer,
        undo,
        redo,
        canUndo,
        canRedo,
        isDirty,
        revertDraft,
        resetAdjustments,
        aiPrompt,
        setAiPrompt,
        aiLoading,
        decomposing,
        saving,
        aiError,
        isDragging,
        isCanvasReady,
        onContentStatusChange,
        save,
        applyAiEdit,
        decompose,
        handleDragOver,
        handleDragLeave,
        handleDrop,
    } = useEditorController({
        image,
        imageCredential,
        model: aiEditModel,
        effectTarget,
        maskImage: supportsTransformMask ? transformMaskFile : null,
        localReasoning,
        onSave,
    });
    const { brightness, contrast, saturation, filter } = targetAdjustments;
    const aiReferenceWarning = getAiTransformReferenceWarning(aiEditModel, referenceImages.length, draft);
    const decompositionPlan = draft ? planLayerDecompositionTarget(draft, decompositionTarget) : null;
    const localReplayInput = localReplayDraft?.request.localRunInputs;
    const localTargetUnavailable = !!localReplayDraft && localReplayDraft.targetKey === null;
    const layeredRouteWarning = layeredRouteState.status === 'error' ? layeredRouteState.message
        : layeredRoute?.ready === false || (layeredRoute && !layeredRoute.features.layerDecomposition)
            ? layeredRoute.reason ?? 'Check the Qwen-Image-Layered weights and runtime in Settings.'
            : null;
    useEffect(() => { onBusyChange(aiLoading || saving || importing); }, [aiLoading, saving, importing, onBusyChange]);

    const targetKey = getMaskTargetKey(image?.id, draft);
    const activeLocalReplay = draft && localReplayDraft && localReplayInput && !localTargetUnavailable
        && localReplayDraft.targetKey === targetKey && localReplayDraft.layerStack === draft.layerStack
        && localReplayDraft.adjustments === draft.adjustments && equalReferences(localReplayInput.references, draft.references)
        ? localReplayDraft.request : undefined;
    const targetBounds = activeLocalReplay?.localRunInputs?.targetDimensions ?? (draft ? planAiTransformTarget(draft).targetBounds : undefined);
    const resetMask = (message: string | null) => {
        maskTargetKeyRef.current = null;
        maskOperationRef.current += 1;
        setTransformMaskFile(null);
        setMaskTargetUrl(null);
        setMaskEditorOpen(false);
        setMaskLoading(false);
        setMaskError(message);
    };
    const syncMaskTarget = useEffectEvent(() => {
        if (maskTargetKeyRef.current !== null && maskTargetKeyRef.current !== targetKey) {
            resetMask('Transform target changed. The mask was cleared; repaint it for this target.');
        }
    });
    useEffect(() => { syncMaskTarget(); }, [targetKey]);
    useEffect(() => () => { maskOperationRef.current += 1; }, []);

    const restoreReplay = useEffectEvent(() => {
        setRequiresReplayMask(Boolean(replay?.mask));
        setLocalReplayDraft(undefined);
        if (!replay) return;
        if (replay.model) setAiEditModel(replay.model);
        if (replay.prompt !== null) setAiPrompt(replay.prompt);
        setLocalOptions(replay.localOptions);
        setFluxBoxesText(undefined);
        let replayTargetKey = targetKey;
        const target = replay.mask?.target;
        let selection: string[] | undefined;
        if (draft && target && target.kind !== 'legacy') {
            const recordedIds = new Set(target.kind === 'selected-layers' ? target.layerIds : []);
            const selectedLayers = draft.layerStack.layers.filter((layer) => layer.visible && recordedIds.has(layer.id));
            if (target.kind === 'selected-layers' && (
                selectedLayers.length !== recordedIds.size || selectedLayers.every((layer) => layer.kind === 'base')
            )) {
                resetMask('The saved mask target is unavailable. Choose a target and paint a new mask.');
                return;
            }
            selection = selectedLayers.map((layer) => layer.id);
        } else if (draft && replay.localRunInputs) {
            const resultLayer = draft.layerStack.layers.find((layer) => layer.id === replay.localTargetLayerId && layer.visible && layer.kind === 'ai-result');
            if (replay.localTargetLayerId !== undefined && !resultLayer) {
                replayTargetKey = null;
            } else {
                selection = resultLayer ? [resultLayer.id] : [];
            }
        }
        if (draft && selection) {
            selectLayers(selection);
            replayTargetKey = getMaskTargetKey(image?.id, { ...draft, selectedLayerIds: selection });
        }
        if (draft && replay.localRunInputs) {
            restoreReferences(replay.localRunInputs.references);
            setLocalReplayDraft({ request: replay, layerStack: draft.layerStack, adjustments: draft.adjustments, targetKey: replayTargetKey });
        }
        maskOperationRef.current += 1;
        maskTargetKeyRef.current = replay.mask ? replayTargetKey : null;
        setTransformMaskFile(replay.mask?.image ?? null);
        setMaskError(null);
    });
    useEffect(() => {
        if (!draftLoading) restoreReplay();
    }, [replay, draftLoading]);

    useEffect(() => () => {
        if (maskTargetUrl) {
            URL.revokeObjectURL(maskTargetUrl);
        }
    }, [maskTargetUrl]);

    const closeMaskEditor = () => {
        maskOperationRef.current += 1;
        setMaskEditorOpen(false);
    };

    const openMaskEditor = async () => {
        if (!draft || !targetKey) {
            return;
        }

        const operation = ++maskOperationRef.current;
        maskTargetKeyRef.current = targetKey;
        setMaskEditorOpen(true);
        setMaskLoading(true);
        setMaskError(null);
        try {
            const input = await renderAiTransformEditInput({
                draft,
                adjustments,
                referenceImages: [],
            });
            if (operation !== maskOperationRef.current) return;
            const url = URL.createObjectURL(input.sourceImage);
            setMaskTargetUrl((previousUrl) => {
                if (previousUrl) URL.revokeObjectURL(previousUrl);
                return url;
            });
        } catch (error) {
            if (operation === maskOperationRef.current) setMaskError(error instanceof Error ? error.message : 'Failed to render transform target');
        } finally {
            if (operation === maskOperationRef.current) setMaskLoading(false);
        }
    };

    const handleMaskTargetLoad = (event: React.SyntheticEvent<HTMLImageElement>) => {
        const canvas = maskCanvasRef.current;
        if (!canvas) return;

        const imageElement = event.currentTarget;
        canvas.width = imageElement.naturalWidth;
        canvas.height = imageElement.naturalHeight;
        const context = canvas.getContext('2d');
        if (!context) return;

        context.clearRect(0, 0, canvas.width, canvas.height);
        if (!transformMaskFile) return;

        const operation = maskOperationRef.current;
        const maskUrl = URL.createObjectURL(transformMaskFile);
        const maskImage = new Image();
        maskImage.onload = () => {
            URL.revokeObjectURL(maskUrl);
            if (operation !== maskOperationRef.current) return;
            if (maskImage.naturalWidth !== canvas.width || maskImage.naturalHeight !== canvas.height) {
                setTransformMaskFile(null);
                setMaskError('Saved mask does not match this target. Paint a new mask.');
                return;
            }
            context.drawImage(maskImage, 0, 0);
        };
        maskImage.onerror = () => URL.revokeObjectURL(maskUrl);
        maskImage.src = maskUrl;
    };

    const paintMaskAt = (event: React.PointerEvent<HTMLCanvasElement>) => {
        const canvas = maskCanvasRef.current;
        const context = canvas?.getContext('2d');
        if (!canvas || !context) return;

        const rect = canvas.getBoundingClientRect();
        const x = (event.clientX - rect.left) * (canvas.width / rect.width);
        const y = (event.clientY - rect.top) * (canvas.height / rect.height);

        context.save();
        context.globalCompositeOperation = maskTool === 'eraser' ? 'destination-out' : 'source-over';
        context.fillStyle = 'rgba(255, 255, 255, 1)';
        context.beginPath();
        context.arc(x, y, maskBrushSize / 2, 0, Math.PI * 2);
        context.fill();
        context.restore();
    };

    const handleMaskPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
        paintingMaskRef.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
        paintMaskAt(event);
    };

    const stopMaskPainting = () => {
        paintingMaskRef.current = false;
    };

    const handleMaskPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
        if (paintingMaskRef.current) {
            paintMaskAt(event);
        }
    };

    const clearTransformMask = () => {
        maskOperationRef.current += 1;
        const canvas = maskCanvasRef.current;
        const context = canvas?.getContext('2d');
        if (canvas && context) {
            context.clearRect(0, 0, canvas.width, canvas.height);
        }
        setTransformMaskFile(null);
        setMaskError(null);
    };

    const continueWithoutMask = () => {
        clearTransformMask();
        setRequiresReplayMask(false);
        setLocalReplayDraft(undefined);
    };

    const handleAiEdit = async () => {
        if (canRunTransform && !localTargetUnavailable && !waitingForReplayMask && !unsupportedPaintedMask
            && await applyAiEdit({ localOptions, fluxBoxesText, replay: activeLocalReplay })) {
            setRequiresReplayMask(false);
            setLocalReplayDraft(undefined);
        }
    };

    const changeTransformModel = (model: ImageModelSlug) => {
        setAiEditModel(model);
        setLocalOptions(undefined);
        setLocalReplayDraft(undefined);
        setFluxBoxesText(undefined);
        if (!imageModelSupportsTransformMask(model) && !isNewLocalImageModelSlug(model)) resetMask(null);
    };

    const changeTransformPrompt = (prompt: string) => {
        setAiPrompt(prompt);
        setLocalReplayDraft(undefined);
    };

    const changeLocalOptions = (options: LocalImageOptions) => {
        setLocalOptions(options);
        setLocalReplayDraft(undefined);
    };

    const applyTransformMask = async () => {
        const operation = maskOperationRef.current;
        const canvas = maskCanvasRef.current;
        const context = canvas?.getContext('2d');
        if (!canvas || !context) {
            setMaskError('Mask editor is not ready.');
            return;
        }

        const maskData = context.getImageData(0, 0, canvas.width, canvas.height);
        if (classifyTransformMaskCoverage(maskData) === 'empty') {
            setMaskError('Paint a mask before applying it.');
            return;
        }

        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
        if (operation !== maskOperationRef.current) return;
        if (!blob) {
            setMaskError('Failed to create mask image.');
            return;
        }

        setTransformMaskFile(new File([blob], 'transform-mask.png', { type: 'image/png' }));
        setLocalReplayDraft(undefined);
        setMaskEditorOpen(false);
        setMaskError(null);
    };

    const handleReferencePaste = (event: React.ClipboardEvent) => {
        const files = getImageFilesFromClipboard(event);
        if (files.length === 0) {
            return;
        }

        event.preventDefault();
        addReferenceFiles(files);
    };

    useEffect(() => {
        const isTextInput = (target: EventTarget | null) => {
            const element = target as HTMLElement | null;
            return !!element?.closest('input, textarea, select, [contenteditable="true"]');
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (!isActive || draftLoading || aiLoading || saving || document.querySelector('dialog[open]')) return;
            const shortcut = resolveEditorShortcut({
                key: event.key,
                metaKey: event.metaKey,
                ctrlKey: event.ctrlKey,
                shiftKey: event.shiftKey,
                isTextInput: isTextInput(event.target),
            });
            if (!shortcut) {
                return;
            }

            event.preventDefault();
            if (shortcut === 'save') {
                void save(false);
            } else if (shortcut === 'undo') {
                undo();
            } else if (shortcut === 'redo') {
                redo();
            } else if (shortcut === 'duplicate') {
                duplicateSelectedLayers();
            } else if (shortcut === 'delete') {
                deleteSelectedLayers();
            } else if (shortcut === 'clear-selection') {
                clearSelection();
            } else if (shortcut.startsWith('nudge-')) {
                const step = event.shiftKey ? 10 : 1;
                const [dx, dy] = shortcut === 'nudge-up'
                    ? [0, -step]
                    : shortcut === 'nudge-down'
                        ? [0, step]
                        : shortcut === 'nudge-left'
                            ? [-step, 0]
                            : [step, 0];
                nudgeSelectedLayers(dx, dy);
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isActive, draftLoading, aiLoading, saving, clearSelection, deleteSelectedLayers, duplicateSelectedLayers, nudgeSelectedLayers, redo, save, undo]);

    if (!image) {
        return (
            <div className="empty-archive">
                <div className="empty-state glass-panel">
                    <Palette size={48} className="dim-icon" />
                    <h1>Editor</h1>
                    <p>Choose an image from your archive to start editing.</p>
                    <button className="btn-primary" onClick={onOpenArchive}>Open Archive</button>
                </div>
            </div>
        );
    }

    const captionRun = draft?.pendingAiTransforms?.at(-1)?.localRun ?? image.actualParameters?.localEdit;
    const referenceToView = viewingReferenceIndex === null ? undefined : referencePreviews[viewingReferenceIndex];
    const currentEditModelIsOffered = editModelChoices.some(({ slug }) => slug === aiEditModel);

    return (
        <div className="editor-container">
            <header className="view-header">
                <div className="header-flex">
                    <div><h1>Editor</h1><p>{draftLoading ? 'Restoring your draft…' : importing ? 'Importing your images…' : saving ? 'Saving your image…' : isDirty ? 'Changes not yet saved to archive' : 'No unsaved changes'}</p></div>
                    <div className="editor-toolbar">
                        <button className="btn-ghost btn-icon" onClick={undo} disabled={!canUndo || aiLoading || saving} aria-label="Undo" title="Undo (⌘/Ctrl Z)"><Undo2 size={18} /></button>
                        <button className="btn-ghost btn-icon" onClick={redo} disabled={!canRedo || aiLoading || saving} aria-label="Redo" title="Redo (⌘/Ctrl Shift Z)"><Redo2 size={18} /></button>
                        <button className="btn-ghost" onClick={() => { void save(true); }} disabled={!isCanvasReady || importing || aiLoading || saving}><Copy size={18} /> Save as copy</button>
                        <button className="btn-amber" onClick={() => { void save(false); }} disabled={!isCanvasReady || !isDirty || importing || aiLoading || saving}><Save size={18} /> {saving ? 'Saving…' : 'Save changes'}</button>
                    </div>
                </div>
                <Presence>{draftError && <div key="draft-error" className="error-message" role="alert">{draftError}</div>}
                {aiError && <div key="ai-error" className="error-message" role="alert">{aiError}</div>}</Presence>
            </header>

            <div className="editor-grid">
                <div className="canvas-area glass-panel" inert={draftLoading || aiLoading || saving}>
                    {isActive && layerStack && (
                        <EditorCanvas
                            layerStack={layerStack}
                            adjustments={adjustments}
                            selectedLayerIds={selectedLayerIds}
                            primarySelectedLayerId={primarySelectedLayerId}
                            onSelectLayer={selectLayer}
                            onTransformLayer={updateLayerTransform}
                            onContentStatusChange={onContentStatusChange}
                        />
                    )}
                </div>

                <fieldset className="editor-sidebar glass-panel" disabled={draftLoading || aiLoading || saving}>
                    {layerStack && (
                        <div className="sidebar-group">
                            <div className="section-title">
                                <Layers size={18} className="icon-purple" />
                                <h3>Layers</h3>
                            </div>
                            <label className="upload-layer">
                                <input
                                    type="file"
                                    accept="image/*,.svg"
                                    multiple
                                    onChange={(e) => {
                                        void addLayerFiles(Array.from(e.target.files || []));
                                        e.currentTarget.value = '';
                                    }}
                                    className="file-input-overlay"
                                    aria-label="Add image layers"
                                />
                                <Upload size={16} />
                                Add image layer
                            </label>
                            <div className="layer-create-actions">
                                <button className="filter-btn" type="button" onClick={addTextLayer}>Add text layer</button>
                                <button className="filter-btn" type="button" onClick={() => addShapeLayer('rectangle')}>Add rectangle</button>
                                <button className="filter-btn" type="button" onClick={() => addShapeLayer('ellipse')}>Add ellipse</button>
                            </div>
                            <LayerPanel
                                layerStack={layerStack}
                                selectedLayerIds={selectedLayerIds}
                                primarySelectedLayerId={primarySelectedLayerId}
                                onSelectLayer={selectLayer}
                                onRenameLayer={renameLayer}
                                onSetVisible={setLayerVisible}
                                onSetOpacity={setLayerOpacity}
                                onSetLocked={setLayerLocked}
                                onSetBlendMode={setLayerBlendMode}
                                onEditText={editTextLayer}
                                onEditShape={editShapeLayer}
                                onReorder={reorderLayerTo}
                                onDuplicate={duplicateSelectedLayers}
                                onDelete={deleteSelectedLayers}
                                onMove={moveSelectedLayer}
                            />
                        </div>
                    )}

                    <div className="sidebar-group option-group">
                        <label htmlFor="editor-effect-target">Effect target</label>
                        <select
                            id="editor-effect-target"
                            value={effectTarget}
                            aria-describedby={effectTarget === 'layer' ? 'editor-effect-layer' : undefined}
                            onChange={(event) => setEffectTarget(event.target.value === 'layer' ? 'layer' : 'composition')}
                        >
                            <option value="composition">Composition</option>
                            <option value="layer">Selected layer</option>
                        </select>
                        {effectTarget === 'layer' && (
                            <output id="editor-effect-layer" className="slider-label">
                                {!effectLayer ? 'Select one layer to edit its effects.'
                                    : !canEditEffects ? `Unlock ${effectLayer.name} to edit its effects.`
                                        : `${effectLayer.name}${effectLayer.visible ? '' : ' (hidden)'}`}
                            </output>
                        )}
                    </div>

                    <div className="sidebar-group">
                        <button
                            className="section-title section-toggle"
                            type="button"
                            aria-expanded={adjustmentsOpen}
                            aria-controls="editor-adjustments-panel"
                            onClick={() => setAdjustmentsOpen((open) => !open)}
                        >
                            <Sliders size={18} className="icon-purple" />
                            <span className="section-heading">Adjustments</span>
                            {adjustmentsOpen ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                        </button>

                        <div id="editor-adjustments-panel" className="collapsible-section-body" hidden={!adjustmentsOpen} inert={!adjustmentsOpen}>
                            <div className="slider-group">
                                <div className="slider-label">
                                    <span>Brightness</span>
                                    <span>{brightness}%</span>
                                </div>
                                <input
                                    aria-label="Brightness" aria-valuetext={`${brightness}%`}
                                    type="range" min="0" max="200" value={brightness}
                                    disabled={!canEditEffects}
                                    onChange={(e) => setBrightness(Number(e.target.value))}
                                    className="editor-slider"
                                    onPointerDown={beginAdjustment}
                                    onPointerUp={endAdjustment}
                                    onPointerCancel={endAdjustment}
                                    onBlur={endAdjustment}
                                />
                            </div>

                            <div className="slider-group">
                                <div className="slider-label">
                                    <span>Contrast</span>
                                    <span>{contrast}%</span>
                                </div>
                                <input
                                    aria-label="Contrast" aria-valuetext={`${contrast}%`}
                                    type="range" min="0" max="200" value={contrast}
                                    disabled={!canEditEffects}
                                    onChange={(e) => setContrast(Number(e.target.value))}
                                    className="editor-slider"
                                    onPointerDown={beginAdjustment}
                                    onPointerUp={endAdjustment}
                                    onPointerCancel={endAdjustment}
                                    onBlur={endAdjustment}
                                />
                            </div>

                            <div className="slider-group">
                                <div className="slider-label">
                                    <span>Saturation</span>
                                    <span>{saturation}%</span>
                                </div>
                                <input
                                    aria-label="Saturation" aria-valuetext={`${saturation}%`}
                                    type="range" min="0" max="200" value={saturation}
                                    disabled={!canEditEffects}
                                    onChange={(e) => setSaturation(Number(e.target.value))}
                                    className="editor-slider"
                                    onPointerDown={beginAdjustment}
                                    onPointerUp={endAdjustment}
                                    onPointerCancel={endAdjustment}
                                    onBlur={endAdjustment}
                                />
                            </div>
                        </div>
                    </div>

                    <div className="sidebar-group">
                        <button
                            className="section-title section-toggle"
                            type="button"
                            aria-expanded={filtersOpen}
                            aria-controls="editor-filters-panel"
                            onClick={() => setFiltersOpen((open) => !open)}
                        >
                            <MoveHorizontal size={18} className="icon-purple" />
                            <span className="section-heading">Filters</span>
                            {filtersOpen ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                        </button>
                        <div id="editor-filters-panel" className="collapsible-section-body" hidden={!filtersOpen} inert={!filtersOpen}>
                            <div className="filter-grid">
                                {Object.entries(FILTER_OPTIONS).map(([value, label]) => {
                                    const active = (effectTarget === 'composition' || !!effectLayer) && filter === value;
                                    return (
                                        <button
                                            key={value}
                                            className={`filter-btn ${active ? 'active' : ''}`}
                                            aria-pressed={active}
                                            disabled={!canEditEffects}
                                            onClick={() => setFilter(value)}
                                        >{label}</button>
                                    );
                                })}
                            </div>
                        </div>
                    </div>

                    {layeredCatalogRoute && <details className="sidebar-group" onToggle={(event) => setDecompositionOpen(event.currentTarget.open)}>
                        <summary>Qwen-Image-Layered</summary>
                        <div className="ai-edit-box">
                            <label className="option-group">
                                Decomposition target
                                <select value={decompositionTarget} onChange={(event) => setDecompositionTarget(event.target.value === 'selected' ? 'selected' : 'composition')}>
                                    <option value="composition">Visible composition</option>
                                    <option value="selected">Selected raster layer</option>
                                </select>
                            </label>
                            <label className="option-group">
                                Layer count
                                <select value={layerCount} onChange={(event) => setLayerCount(Number(event.target.value))}>
                                    {QWEN_LAYER_COUNTS.map((count) => <option key={count} value={count}>{count}</option>)}
                                </select>
                            </label>
                            <LocalStepsField model={QWEN_IMAGE_LAYERED_IMAGE_MODEL} value={layerSteps}
                                disabled={aiLoading || decomposing} onChange={setLayerSteps} />
                            <p className="field-relationship-note">320 resolution bucket</p>
                            {!decompositionPlan && <p className="field-relationship-note">
                                {decompositionTarget === 'selected' ? 'Select one visible raster layer.' : 'Show at least one layer to decompose the composition.'}
                            </p>}
                            {layeredRouteState.status === 'checking' && <p role="status">Checking model runtime…</p>}
                            {layeredRouteWarning && <p className="info-message mini">{layeredRouteWarning} <button type="button" className="inline-link" onClick={onOpenSettings}>Open Settings</button></p>}
                            <button
                                className="btn-amber"
                                type="button"
                                disabled={!validSamplingSteps(layerSteps) || !localCredential || !decompositionPlan || !layeredRoute?.features.layerDecomposition || layeredRoute.ready === false || !isCanvasReady || importing || aiLoading}
                                onClick={() => {
                                    if (localCredential && decompositionPlan) void decompose(localCredential, decompositionPlan, layerCount, layerSteps);
                                }}
                            >
                                {decomposing ? <Loader2 className="spin" size={16} /> : <Layers size={16} />}
                                {decomposing ? 'Decomposing…' : 'Decompose into layers'}
                            </button>
                        </div>
                    </details>}

                    <details className="sidebar-group ai-edit-section" open={!!replay?.prompt}>
                        <summary>AI transform</summary>
                        <div className="ai-edit-box">
                            <div className="option-group">
                                <label htmlFor="editor-image-model">Image model</label>
                                <select id="editor-image-model" value={aiEditModel} onChange={(event) => {
                                    if (isImageModelSlug(event.target.value)) changeTransformModel(event.target.value);
                                }}>
                                    {!currentEditModelIsOffered && <option value={aiEditModel}>{activeModel.label}</option>}
                                    {editModelChoices.map((choice) => <option key={choice.slug} value={choice.slug}>
                                        {choice.label}{isPreferredLocalFlux(choice.slug, localImageModels, 'edits') ? ' (preferred)' : ''}
                                    </option>)}
                                </select>
                            </div>

                            <textarea
                                aria-label="AI transformation prompt"
                                placeholder="Describe your transformation... (e.g. 'Make it a sunset', 'Add a dragon in the sky')"
                                value={aiPrompt}
                                onChange={(e) => changeTransformPrompt(e.target.value)}
                                className="aura-input"
                                style={{ minHeight: '100px', resize: 'vertical' }}
                                disabled={aiLoading || !imageCredential || !isCanvasReady}
                            />
                            {activeModel.provider === LOCAL_PROVIDER && activeModel.capabilities.edits && <LocalImageRunControls
                                model={aiEditModel}
                                operation="edit"
                                route={activeLocalRoute ?? localImageModels?.find(({ id }) => id === aiEditModel)}
                                disabled={aiLoading || (isNewLocalModel && !activeLocalRoute)}
                                options={localOptions}
                                sourceDimensions={targetBounds}
                                fluxBoxesText={fluxBoxesText}
                                onFluxBoxesChange={(text) => {
                                    setFluxBoxesText(text);
                                    setLocalReplayDraft(undefined);
                                }}
                                onChange={changeLocalOptions}
                            />}
                            {(supportsTransformMask || waitingForReplayMask || transformMaskFile) && (
                                <div className="transform-mask-controls">
                                    {supportsTransformMask && (
                                        <button
                                            className={`btn-ghost ${transformMaskFile ? 'active' : ''}`}
                                            type="button"
                                            onClick={() => { void openMaskEditor(); }}
                                            disabled={aiLoading || !isCanvasReady || !draft}
                                        >
                                            <Paintbrush size={16} /> {transformMaskFile ? 'Edit Mask' : 'Mask'}
                                        </button>
                                    )}
                                    {(transformMaskFile || waitingForReplayMask) && (
                                        <button
                                            className="btn-ghost"
                                            type="button"
                                            onClick={continueWithoutMask}
                                            disabled={aiLoading}
                                        >
                                            <X size={16} /> {waitingForReplayMask ? 'Continue without mask' : 'Clear Mask'}
                                        </button>
                                    )}
                                </div>
                            )}
                            {maskStatus && !maskEditorOpen && <div className="info-message mini" role="status">{maskStatus}</div>}
                            {editRoute.status === 'checking' && <p role="status">{editRoute.message}</p>}
                            {editRouteWarning && <p className="info-message mini">{editRouteWarning} <button type="button" className="inline-link" onClick={onOpenSettings}>Open Settings</button></p>}
                            {localTargetUnavailable && <div className="error-message mini" role="alert">
                                The saved AI transform target is unavailable. <button type="button" className="inline-link" onClick={() => setLocalReplayDraft(undefined)}>Use current target</button>
                            </div>}
                            <button
                                className="btn-amber"
                                onClick={() => { void handleAiEdit(); }}
                                disabled={importing || aiLoading || waitingForReplayMask || unsupportedPaintedMask || localTargetUnavailable
                                    || !canRunTransform || !validSamplingSteps(localOptions?.steps) || !aiPrompt.trim() || !imageCredential || !isCanvasReady}
                                style={{ width: '100%' }}
                            >
                                {aiLoading && !decomposing ? <Loader2 className="spin" size={16} /> : <Sparkles size={16} />}
                                {aiLoading && !decomposing ? 'Transforming image...' : 'Transform with AI'}
                            </button>
                            <LocalImageRunCaption run={captionRun} onReuse={captionRun?.model === IDEOGRAM_4_6_DEV_IMAGE_MODEL ? () => {
                                if (captionRun.model !== aiEditModel) changeTransformModel(captionRun.model);
                                changeTransformPrompt(captionRun.effectiveCaption);
                                changeLocalOptions({
                                    ...(captionRun.model === aiEditModel ? localOptions : {}),
                                    promptMode: captionRun.options.promptMode === 'plain' ? 'plain' : 'json',
                                });
                            } : undefined} />

                            <div
                                className={`reference-section mini ${isDragging ? 'dragging' : ''}`}
                                onDragOver={handleDragOver}
                                onDragLeave={handleDragLeave}
                                onDrop={handleDrop}
                                onPaste={handleReferencePaste}
                                tabIndex={0}
                            >
                                <label>Reference images {isDragging ? '- DROP TO UPLOAD' : '(in order)'}</label>
                                <div className="reference-grid mini">
                                    <Presence>{referencePreviews.map((url: string, idx: number) => (
                                        <div key={`${url}-${idx}`} className="reference-preview mini glass-panel">
                                            <button type="button" className="reference-open" aria-label={`Preview reference ${idx + 1}`} onClick={() => setViewingReferenceIndex(idx)}>
                                                <img src={url} alt="Reference" />
                                            </button>
                                            <button
                                                type="button"
                                                className="remove-ref"
                                                aria-label={`Remove reference ${idx + 1}`}
                                                onClick={() => removeReferenceAt(idx)}
                                            >
                                                <X size={12} />
                                            </button>
                                            {referencePreviews.length > 1 && <div style={{ position: 'absolute', bottom: 4, left: 4, display: 'flex', gap: 2 }}>
                                                <button type="button" className="remove-ref" style={{ position: 'static' }} disabled={idx === 0}
                                                    aria-label={`Move reference ${idx + 1} earlier`} onClick={() => moveReference(idx, idx - 1)}>
                                                    <ChevronLeft size={12} />
                                                </button>
                                                <button type="button" className="remove-ref" style={{ position: 'static' }} disabled={idx === referencePreviews.length - 1}
                                                    aria-label={`Move reference ${idx + 1} later`} onClick={() => moveReference(idx, idx + 1)}>
                                                    <ChevronRight size={12} />
                                                </button>
                                            </div>}
                                        </div>
                                    ))}</Presence>
                                    <label className="upload-ref mini glass-panel">
                                        <input
                                            type="file"
                                            multiple
                                            accept="image/*"
                                            onChange={(e) => {
                                                addReferenceFiles(Array.from(e.target.files || []));
                                                e.currentTarget.value = '';
                                            }}
                                            className="file-input-overlay"
                                            aria-label="Add reference images"
                                        />
                                        <Upload size={16} />
                                        <span>Add</span>
                                    </label>
                                </div>
                            </div>

                            {aiReferenceWarning && <div className="info-message mini">{aiReferenceWarning}</div>}
                            {!imageCredential && <div className="error-message mini">{activeModel.provider === LOCAL_PROVIDER
                                ? 'Set Local server URL in Settings'
                                : `Set ${getProviderLabel(activeModel.provider)} API key in Settings`} <button className="inline-link" onClick={onOpenSettings}>Open Settings</button></div>}
                        </div>
                    </details>

                    <div className="editor-actions">
                        <button className="btn-ghost" onClick={resetAdjustments} disabled={!canEditEffects || !hasAdjustments(targetAdjustments)}><RotateCcw size={18} /> Reset adjustments</button>
                        <button className="btn-ghost" onClick={revertDraft} disabled={!isDirty}><Undo2 size={18} /> Revert to saved image</button>
                    </div>
                </fieldset>
            </div>
            <Presence>{referenceToView && viewingReferenceIndex !== null && <ReferenceImageModal
                imageUrl={referenceToView}
                onClose={() => setViewingReferenceIndex(null)}
                hasNext={viewingReferenceIndex < referencePreviews.length - 1}
                hasPrevious={viewingReferenceIndex > 0}
                onNext={() => setViewingReferenceIndex(viewingReferenceIndex + 1)}
                onPrevious={() => setViewingReferenceIndex(viewingReferenceIndex - 1)}
            />}</Presence>
            <Presence>{maskEditorOpen && (
                <Modal label="Transform mask" className="transform-mask-modal" onClose={closeMaskEditor}>
                    <div className="modal-content transform-mask-dialog">
                        <div className="transform-mask-toolbar">
                            <div className="section-title">
                                <Paintbrush size={18} className="icon-purple" />
                                <h3>Transform mask</h3>
                            </div>
                            <button className="modal-close" onClick={closeMaskEditor} aria-label="Close mask editor">
                                <X size={20} />
                            </button>
                        </div>

                        <div className="transform-mask-body">
                            {maskLoading && (
                                <div className="empty-state">
                                    <Loader2 className="spin" size={28} />
                                </div>
                            )}
                            {!maskLoading && maskTargetUrl && (
                                <div className="transform-mask-stage">
                                    <img
                                        src={maskTargetUrl}
                                        alt="AI transform target"
                                        className="transform-mask-target"
                                        onLoad={handleMaskTargetLoad}
                                    />
                                    <canvas
                                        ref={maskCanvasRef}
                                        className="transform-mask-canvas"
                                        onPointerDown={handleMaskPointerDown}
                                        onPointerMove={handleMaskPointerMove}
                                        onPointerUp={stopMaskPainting}
                                        onPointerCancel={stopMaskPainting}
                                        onPointerLeave={stopMaskPainting}
                                    />
                                </div>
                            )}
                        </div>

                        <div className="transform-mask-actions">
                            <div className="toggle-group mask-tool-toggle">
                                <button
                                    className={maskTool === 'brush' ? 'active' : ''}
                                    aria-pressed={maskTool === 'brush'}
                                    onClick={() => setMaskTool('brush')}
                                    type="button"
                                    title="Brush"
                                >
                                    <Paintbrush size={16} />
                                </button>
                                <button
                                    className={maskTool === 'eraser' ? 'active' : ''}
                                    aria-pressed={maskTool === 'eraser'}
                                    onClick={() => setMaskTool('eraser')}
                                    type="button"
                                    title="Eraser"
                                >
                                    <Eraser size={16} />
                                </button>
                            </div>
                            <label className="mask-size-control">
                                <span>Size</span>
                                <input
                                    type="range"
                                    min={8}
                                    max={96}
                                    value={maskBrushSize}
                                    onChange={(event) => setMaskBrushSize(Number(event.target.value))}
                                />
                                <span>{maskBrushSize}</span>
                            </label>
                            <button className="btn-ghost" type="button" onClick={clearTransformMask} disabled={maskLoading}>
                                <RotateCcw size={16} /> Clear
                            </button>
                            <button className="btn-amber" type="button" onClick={() => { void applyTransformMask(); }}>
                                <Save size={16} /> Apply Mask
                            </button>
                        </div>
                        {maskError && <div className="error-message mini">{maskError}</div>}
                    </div>
                </Modal>
            )}</Presence>
        </div>
    );
};

export default EditorView;
