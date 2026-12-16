import { useCallback, useEffect, useRef, useState } from 'react';
import type { ArchiveImage, ArchiveLayerStack } from '../db/types';
import { imageWorkflow, type ImageWorkflow, type LocalImageOptions } from '../image-workflow/ImageWorkflow';
import { FLUX_3_IMAGE_KLEIN_IMAGE_MODEL, isNewLocalImageModelSlug, type ImageModelSlug } from '../utils/openaiModels';
import type { LocalReasoningConfig } from '../autopilot/localReasoningConfig';
import type { EditorReplay } from '../lineage/replayLineageStep';
import type { EditorLocalRunInputs } from '../lineage/localRunInputs';
import { withFluxImageBoxes } from '../generate-session/localImageOptions';
import { dataURLtoFile, fileToDataURL } from '../utils/file';
import { useEditorSession, type EffectTarget } from './useEditorSession';
import { renderLayerStackToDataUrl } from './renderLayerStack';
import { maskTransformResult } from './transformMask';
import {
    applyAiTransformResultToDraft,
    blobToTransformMaskAsset,
    getAiTransformSaveProvenance,
    renderAiTransformEditInput,
    type AiTransformRenderer,
} from './aiTransform';
import {
    hasDurableLayerStack,
    planAiTransformTarget,
    type AiTransformTargetPlan,
    type EditorAdjustments,
    type EditorDraft,
} from './layers';
import type { EditorSaveContext } from '../archive/saveArchiveImage';
import { runLayerDecomposition } from './layerDecomposition';

export type SaveEditorImage = (updatedUrl: string, context: EditorSaveContext, draftRevision: string) => void | Promise<void>;

interface UseEditorControllerOptions {
    image: ArchiveImage | null;
    imageCredential: string | null;
    model: ImageModelSlug;
    effectTarget: EffectTarget;
    maskImage?: File | Blob | null;
    localReasoning?: LocalReasoningConfig | null;
    onSave: SaveEditorImage;
}

export function useEditorController({
    image,
    imageCredential,
    model,
    effectTarget,
    maskImage,
    localReasoning,
    onSave,
}: UseEditorControllerOptions) {
    const { commitDraft, getStoredRevision, addLayerFiles: importLayerFiles, addReferenceFiles: importReferenceFiles, ...session } = useEditorSession(image, effectTarget);
    const { draft, draftLoading, adjustments, referenceImages, hasPendingImports, isCurrentDraft } = session;
    const [canvasContent, setCanvasContent] = useState<{ layerStack: ArchiveLayerStack; ready: boolean; error: string | null } | null>(null);
    const currentContent = canvasContent?.layerStack === draft?.layerStack ? canvasContent : null;
    const isCanvasReady = !draftLoading && currentContent?.ready === true;
    const onContentStatusChange = useCallback((layerStack: ArchiveLayerStack, status: { ready: boolean; error: string | null }) => {
        setCanvasContent({ layerStack, ...status });
    }, []);
    const operationInProgress = useRef(false);
    const [saving, setSaving] = useState(false);
    const [aiPrompt, setAiPrompt] = useState('');
    const [aiLoading, setAiLoading] = useState(false);
    const [decomposing, setDecomposing] = useState(false);
    const decomposition = useRef<AbortController | null>(null);
    const [aiError, setAiError] = useState<string | null>(null);
    const [isDragging, setIsDragging] = useState(false);
    useEffect(() => () => { decomposition.current?.abort(); }, []);

    const addLayerFiles = useCallback((files: File[]) => {
        if (operationInProgress.current) return;
        return importLayerFiles(files);
    }, [importLayerFiles]);

    const addReferenceFiles = useCallback((files: File[]) => {
        if (operationInProgress.current) return;
        return importReferenceFiles(files);
    }, [importReferenceFiles]);

    const save = useCallback(async (isCopy: boolean = false) => {
        if (!draft || draftLoading || !isCurrentDraft(draft) || hasPendingImports() || operationInProgress.current) {
            return;
        }

        operationInProgress.current = true;
        setSaving(true);
        setAiError(null);
        try {
            const [dataUrl, revision] = await Promise.all([
                renderLayerStackToDataUrl(draft.layerStack, draft.adjustments),
                getStoredRevision(),
            ]);
            await onSave(dataUrl, buildEditorSaveContext({ isCopy, draft }), revision);
        } catch (err: unknown) {
            setAiError(err instanceof Error ? err.message : 'Failed to save image');
        } finally {
            operationInProgress.current = false;
            setSaving(false);
        }
    }, [
        draft,
        draftLoading,
        getStoredRevision,
        hasPendingImports,
        isCurrentDraft,
        onSave,
    ]);

    const applyAiEdit = useCallback(async ({ localOptions, fluxBoxesText, replay }: {
        localOptions?: LocalImageOptions;
        fluxBoxesText?: string;
        replay?: EditorReplay;
    } = {}) => {
        if (!imageCredential || !aiPrompt.trim() || !draft || !isCanvasReady || !isCurrentDraft(draft)
            || hasPendingImports() || operationInProgress.current) {
            return;
        }

        operationInProgress.current = true;
        setAiLoading(true);
        setAiError(null);

        try {
            const nextDraft = await runEditorAiTransform({
                imageCredential,
                model,
                prompt: aiPrompt,
                draft,
                adjustments,
                referenceImages,
                maskImage,
                localReasoning: localReasoning ?? undefined,
                localOptions: model === FLUX_3_IMAGE_KLEIN_IMAGE_MODEL ? withFluxImageBoxes(localOptions, fluxBoxesText) : localOptions,
                localReplay: replay?.localReplay,
                localRunInputs: replay?.localRunInputs,
                makeId: () => crypto.randomUUID(),
            });

            if (!isCurrentDraft(draft)) return;
            commitDraft(nextDraft);
            setAiPrompt('');
            return true;
        } catch (err: unknown) {
            if (isCurrentDraft(draft)) setAiError(err instanceof Error ? err.message : 'AI Edit failed');
        } finally {
            operationInProgress.current = false;
            setAiLoading(false);
        }
    }, [adjustments, aiPrompt, imageCredential, commitDraft, draft, hasPendingImports, isCanvasReady, isCurrentDraft, localReasoning, maskImage, model, referenceImages]);

    const decompose = useCallback(async (credential: string, plan: AiTransformTargetPlan, layerCount: number, steps?: number) => {
        if (!draft || !isCanvasReady || !isCurrentDraft(draft) || hasPendingImports() || operationInProgress.current) return;

        const controller = new AbortController();
        operationInProgress.current = true;
        decomposition.current = controller;
        setDecomposing(true);
        setAiError(null);
        try {
            const nextDraft = await runLayerDecomposition({ draft, plan, credential, layerCount, steps, signal: controller.signal });
            if (isCurrentDraft(draft)) commitDraft(nextDraft);
        } catch (error: unknown) {
            if (isCurrentDraft(draft)) setAiError(error instanceof Error ? error.message : 'Layer decomposition failed.');
        } finally {
            operationInProgress.current = false;
            decomposition.current = null;
            if (!controller.signal.aborted) setDecomposing(false);
        }
    }, [commitDraft, draft, hasPendingImports, isCanvasReady, isCurrentDraft]);

    const handleDragOver = useCallback((e: React.DragEvent) => {
        e.preventDefault();
        setIsDragging(true);
    }, []);

    const handleDragLeave = useCallback((e: React.DragEvent) => {
        e.preventDefault();
        setIsDragging(false);
    }, []);

    const handleDrop = useCallback((e: React.DragEvent) => {
        e.preventDefault();
        setIsDragging(false);

        const files = Array.from(e.dataTransfer.files).filter((file) => file.type.startsWith('image/'));
        if (files.length > 0) {
            addReferenceFiles(files);
        }
    }, [addReferenceFiles]);

    return {
        ...session,
        addLayerFiles,
        addReferenceFiles,
        draftError: currentContent?.error ?? session.draftError,
        saving,
        aiPrompt,
        setAiPrompt,
        aiLoading: aiLoading || decomposing,
        decomposing,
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
    };
}

export interface RunEditorAiTransformOptions {
    imageCredential: string;
    model: ImageModelSlug;
    prompt: string;
    draft: EditorDraft;
    adjustments: EditorAdjustments;
    referenceImages: File[];
    maskImage?: File | Blob | null;
    localOptions?: LocalImageOptions;
    localReasoning?: LocalReasoningConfig;
    localReplay?: EditorReplay['localReplay'];
    localRunInputs?: EditorLocalRunInputs;
    makeId: () => string;
    editImage?: ImageWorkflow['edit'];
    render?: AiTransformRenderer;
}

export async function runEditorAiTransform({
    imageCredential,
    model,
    prompt,
    draft,
    adjustments,
    referenceImages,
    maskImage,
    localOptions,
    localReasoning,
    localReplay,
    localRunInputs,
    makeId,
    editImage = imageWorkflow.edit,
    render,
}: RunEditorAiTransformOptions) {
    if (maskImage && adjustments.filter.includes('blur(')) {
        throw new Error('Switch the composition from Soft to Normal before applying a painted mask. Composition blur changes pixels outside the mask.');
    }
    const editPrompt = isNewLocalImageModelSlug(model) ? prompt : prompt.trim();
    const editInput = localRunInputs ? {
        targetPlan: planAiTransformTarget(draft),
        sourceImage: dataURLtoFile(localRunInputs.target, 'edit-input.png'),
        compositionContextImage: localRunInputs.compositionContext
            ? dataURLtoFile(localRunInputs.compositionContext, 'composition-context.png') : null,
        referenceImages: imageWorkflow.hydrateReferences(localRunInputs.references),
    } : await renderAiTransformEditInput({ draft, adjustments, referenceImages, render });
    const { targetPlan, sourceImage, compositionContextImage } = editInput;
    const sourceDimensions = localRunInputs?.targetDimensions ?? {
        width: targetPlan.targetBounds.width,
        height: targetPlan.targetBounds.height,
    };
    const editResult = await editImage({
        credential: imageCredential,
        model,
        prompt: editPrompt,
        sourceImage,
        sourceDimensions,
        compositionContextImage,
        referenceImages: editInput.referenceImages,
        maskImage,
        quality: 'medium',
        localOptions,
        localReasoning,
        localReplay,
    });
    const exactInputs = editResult.localRun ? localRunInputs ?? {
        target: await fileToDataURL(sourceImage),
        targetDimensions: sourceDimensions,
        ...(compositionContextImage ? { compositionContext: await fileToDataURL(compositionContextImage) } : {}),
        references: await imageWorkflow.serializeReferences(editInput.referenceImages),
    } : undefined;
    const resultUrl = maskImage
        ? await maskTransformResult({ mask: maskImage, source: sourceImage, resultUrl: editResult.imageUrl })
        : editResult.imageUrl;
    const transformMask = maskImage
        ? await blobToTransformMaskAsset(maskImage, targetPlan.mode === 'selected-layers' ? targetPlan.targetLayerIds : undefined)
        : null;

    return applyAiTransformResultToDraft(
        draft,
        targetPlan,
        resultUrl,
        makeId,
        {
            prompt: editPrompt,
            model,
            costLedger: editResult.costLedger,
            transformMask,
            localRun: editResult.localRun,
            localRunInputs: exactInputs,
        },
    );
}

export interface BuildEditorSaveContextOptions {
    isCopy: boolean;
    draft: EditorDraft;
}

export function buildEditorSaveContext({
    isCopy,
    draft,
}: BuildEditorSaveContextOptions): EditorSaveContext {
    const saveProvenance = getAiTransformSaveProvenance(draft);

    return {
        isCopy,
        references: draft.references,
        adjustments: draft.adjustments,
        layerStack: hasDurableLayerStack(draft.layerStack) ? draft.layerStack : null,
        aiEditPrompt: saveProvenance?.aiEditPrompt,
        aiEditModel: saveProvenance?.aiEditModel,
        costLedger: saveProvenance?.costLedger,
        transformMask: saveProvenance?.transformMask ?? undefined,
        targetMode: saveProvenance?.targetMode,
        targetLayerCount: saveProvenance?.targetLayerCount,
        targetIncludesBaseLayer: saveProvenance?.targetIncludesBaseLayer,
        aiResultLayerId: saveProvenance?.aiResultLayerId,
        aiResultLayerName: saveProvenance?.aiResultLayerName,
        localRun: saveProvenance?.localRun,
        localRunInputs: saveProvenance?.localRunInputs,
    };
}
