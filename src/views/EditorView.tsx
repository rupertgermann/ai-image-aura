import Modal from '../components/Modal';
import Presence from '../components/Presence';
import React, { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Undo2, Redo2, Save, MoveHorizontal, Sliders, Palette, Sparkles, Loader2, X, Upload, Copy, Layers, RotateCcw, ChevronDown, ChevronRight, Paintbrush, Eraser } from 'lucide-react';
import type { ArchiveImage } from '../db/types';
import { EditorCanvas } from '../editor/EditorCanvas';
import { LayerPanel } from '../editor/LayerPanel';
import { resolveEditorShortcut } from '../editor/shortcuts';
import { useEditorController } from '../editor/useEditorController';
import type { EditorSaveContext } from '../archive/saveArchiveImage';
import { LOCAL_PROVIDER, getProviderLabel, isImageModelSlug, resolveImageModelConfig, sanitizeImageModel, type ImageModelSlug, type Provider } from '../utils/openaiModels';
import { getImageModelUiChoices, imageModelSupportsTransformMask } from '../image-models/ImageModelControls';
import { getImageFilesFromClipboard } from '../references/clipboard';
import { getAiTransformReferenceWarning, renderAiTransformEditInput } from '../editor/aiTransform';
import { classifyTransformMaskCoverage } from '../editor/transformMask';
import { hasAdjustments, planAiTransformTarget, type EditorDraft } from '../editor/layers';
import type { EffectTarget } from '../editor/useEditorSession';
import type { EditorReplay } from '../lineage/replayLineageStep';
import { useLocalStorage } from '../hooks/useLocalStorage';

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
    getProviderCredential: (provider: Provider) => string | null;
    onSave: (updatedUrl: string, context: EditorSaveContext) => void;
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

const EditorView: React.FC<EditorViewProps> = ({ isActive, onBusyChange, image, replay, getProviderCredential, onSave, onOpenArchive, onOpenSettings }) => {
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
    const maskCanvasRef = useRef<HTMLCanvasElement>(null);
    const maskTargetKeyRef = useRef<string | null>(null);
    const maskOperationRef = useRef(0);
    const paintingMaskRef = useRef(false);
    const activeModel = resolveImageModelConfig(aiEditModel);
    const imageCredential = getProviderCredential(activeModel.provider);
    const supportsTransformMask = imageModelSupportsTransformMask(aiEditModel);
    const waitingForReplayMask = requiresReplayMask && (!supportsTransformMask || !transformMaskFile);
    const maskStatus = maskError ?? (waitingForReplayMask ? 'Paint a mask or choose to continue without one.' : null);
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
        addLayerFiles,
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
        saving,
        aiError,
        isDragging,
        isCanvasReady,
        save,
        applyAiEdit,
        handleDragOver,
        handleDragLeave,
        handleDrop,
    } = useEditorController({
        image,
        imageCredential,
        model: aiEditModel,
        effectTarget,
        maskImage: supportsTransformMask ? transformMaskFile : null,
        onSave,
    });
    const { brightness, contrast, saturation, filter } = targetAdjustments;
    const aiReferenceWarning = getAiTransformReferenceWarning(aiEditModel, referenceImages.length, draft);
    useEffect(() => { onBusyChange(aiLoading || saving || importing); }, [aiLoading, saving, importing, onBusyChange]);

    const targetKey = getMaskTargetKey(image?.id, draft);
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

    const restoreReplayMask = useEffectEvent(() => {
        setRequiresReplayMask(Boolean(replay?.mask));
        if (!replay) return;
        if (replay.model) setAiEditModel(replay.model);
        if (replay.prompt) setAiPrompt(replay.prompt);
        let replayTargetKey = targetKey;
        const target = replay.mask?.target;
        if (draft && target && target.kind !== 'legacy') {
            const recordedIds = new Set(target.kind === 'selected-layers' ? target.layerIds : []);
            const selectedLayers = draft.layerStack.layers.filter((layer) => layer.visible && recordedIds.has(layer.id));
            if (target.kind === 'selected-layers' && (
                selectedLayers.length !== recordedIds.size || selectedLayers.every((layer) => layer.kind === 'base')
            )) {
                resetMask('The saved mask target is unavailable. Choose a target and paint a new mask.');
                return;
            }
            const selectedLayerIds = selectedLayers.map((layer) => layer.id);
            selectLayers(selectedLayerIds);
            replayTargetKey = getMaskTargetKey(image?.id, { ...draft, selectedLayerIds });
        }
        maskOperationRef.current += 1;
        maskTargetKeyRef.current = replay.mask ? replayTargetKey : null;
        setTransformMaskFile(replay.mask?.image ?? null);
        setMaskError(null);
    });
    useEffect(() => {
        if (!draftLoading) restoreReplayMask();
    }, [replay, draftLoading]);

    const clearUnsupportedMask = useEffectEvent(() => {
        if (!supportsTransformMask) {
            resetMask(null);
        }
    });
    useEffect(() => { clearUnsupportedMask(); }, [supportsTransformMask]);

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
    };

    const handleAiEdit = async () => {
        if (!waitingForReplayMask && await applyAiEdit()) setRequiresReplayMask(false);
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
                    {layerStack && (
                        <EditorCanvas
                            layerStack={layerStack}
                            adjustments={adjustments}
                            selectedLayerIds={selectedLayerIds}
                            primarySelectedLayerId={primarySelectedLayerId}
                            onSelectLayer={selectLayer}
                            onTransformLayer={updateLayerTransform}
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
                                    accept="image/*"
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

                    <details className="sidebar-group ai-edit-section" open={!!replay?.prompt}>
                        <summary>AI transform</summary>
                        <div className="ai-edit-box">
                            <div className="option-group">
                                <label htmlFor="editor-image-model">Image model</label>
                                <select id="editor-image-model" value={aiEditModel} onChange={(event) => {
                                    if (isImageModelSlug(event.target.value)) setAiEditModel(event.target.value);
                                }}>
                                    {getImageModelUiChoices().map((choice) => <option key={choice.slug} value={choice.slug}>{choice.label}</option>)}
                                </select>
                            </div>

                            <textarea
                                aria-label="AI transformation prompt"
                                placeholder="Describe your transformation... (e.g. 'Make it a sunset', 'Add a dragon in the sky')"
                                value={aiPrompt}
                                onChange={(e) => setAiPrompt(e.target.value)}
                                className="aura-input"
                                style={{ minHeight: '100px', resize: 'vertical' }}
                                disabled={aiLoading || !imageCredential || !isCanvasReady}
                            />
                            {(supportsTransformMask || waitingForReplayMask) && (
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
                            <button
                                className="btn-amber"
                                onClick={() => { void handleAiEdit(); }}
                                disabled={importing || aiLoading || waitingForReplayMask || !aiPrompt.trim() || !imageCredential || !isCanvasReady}
                                style={{ width: '100%' }}
                            >
                                {aiLoading ? <Loader2 className="spin" size={16} /> : <Sparkles size={16} />}
                                {aiLoading ? 'Transforming image...' : 'Transform with AI'}
                            </button>

                            <div
                                className={`reference-section mini ${isDragging ? 'dragging' : ''}`}
                                onDragOver={handleDragOver}
                                onDragLeave={handleDragLeave}
                                onDrop={handleDrop}
                                onPaste={handleReferencePaste}
                                tabIndex={0}
                            >
                                <label>Reference images (optional) {isDragging && '- DROP TO UPLOAD'}</label>
                                <div className="reference-grid mini">
                                    <Presence>{referencePreviews.map((url: string, idx: number) => (
                                        <div key={url} className="reference-preview mini glass-panel">
                                            <img src={url} alt="Reference" />
                                            <button
                                                className="remove-ref"
                                                aria-label={`Remove reference ${idx + 1}`}
                                                onClick={() => removeReferenceAt(idx)}
                                            >
                                                <X size={12} />
                                            </button>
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
