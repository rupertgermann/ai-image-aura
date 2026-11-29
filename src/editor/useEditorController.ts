import { useCallback, useRef, useState } from 'react';
import type { ArchiveImage } from '../db/types';
import { imageWorkflow, type ImageWorkflow } from '../image-workflow/ImageWorkflow';
import type { ImageModelSlug } from '../utils/openaiModels';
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
    type EditorAdjustments,
    type EditorDraft,
} from './layers';
import type { EditorSaveContext } from '../archive/saveArchiveImage';

interface UseEditorControllerOptions {
    image: ArchiveImage | null;
    imageCredential: string | null;
    model: ImageModelSlug;
    effectTarget: EffectTarget;
    maskImage?: File | Blob | null;
    onSave: (updatedUrl: string, context: EditorSaveContext) => void | Promise<void>;
}

export function useEditorController({
    image,
    imageCredential,
    model,
    effectTarget,
    maskImage,
    onSave,
}: UseEditorControllerOptions) {
    const { commitDraft, addLayerFiles: importLayerFiles, addReferenceFiles: importReferenceFiles, ...session } = useEditorSession(image, effectTarget);
    const { draft, draftLoading, adjustments, referenceImages, hasPendingImports } = session;
    const isCanvasReady = !!draft && !draftLoading;
    const operationInProgress = useRef(false);
    const [saving, setSaving] = useState(false);
    const [aiPrompt, setAiPrompt] = useState('');
    const [aiLoading, setAiLoading] = useState(false);
    const [aiError, setAiError] = useState<string | null>(null);
    const [isDragging, setIsDragging] = useState(false);

    const addLayerFiles = useCallback((files: File[]) => {
        if (operationInProgress.current) return;
        return importLayerFiles(files);
    }, [importLayerFiles]);

    const addReferenceFiles = useCallback((files: File[]) => {
        if (operationInProgress.current) return;
        return importReferenceFiles(files);
    }, [importReferenceFiles]);

    const save = useCallback(async (isCopy: boolean = false) => {
        if (!draft || draftLoading || hasPendingImports() || operationInProgress.current) {
            return;
        }

        operationInProgress.current = true;
        setSaving(true);
        setAiError(null);
        try {
            const dataUrl = await renderLayerStackToDataUrl(draft.layerStack, draft.adjustments);
            await onSave(dataUrl, buildEditorSaveContext({ isCopy, draft }));
        } catch (err: unknown) {
            setAiError(err instanceof Error ? err.message : 'Failed to save image');
        } finally {
            operationInProgress.current = false;
            setSaving(false);
        }
    }, [
        draft,
        draftLoading,
        hasPendingImports,
        onSave,
    ]);

    const applyAiEdit = useCallback(async () => {
        if (!imageCredential || !aiPrompt.trim() || !draft || !isCanvasReady || hasPendingImports() || operationInProgress.current) {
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
                makeId: () => crypto.randomUUID(),
            });

            commitDraft(nextDraft);
            setAiPrompt('');
            return true;
        } catch (err: unknown) {
            setAiError(err instanceof Error ? err.message : 'AI Edit failed');
        } finally {
            operationInProgress.current = false;
            setAiLoading(false);
        }
    }, [adjustments, aiPrompt, imageCredential, commitDraft, draft, hasPendingImports, isCanvasReady, maskImage, model, referenceImages]);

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
        saving,
        aiPrompt,
        setAiPrompt,
        aiLoading,
        aiError,
        isDragging,
        isCanvasReady,
        save,
        applyAiEdit,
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
    makeId,
    editImage = imageWorkflow.edit,
    render,
}: RunEditorAiTransformOptions) {
    if (maskImage && adjustments.filter.includes('blur(')) {
        throw new Error('Switch the composition from Soft to Normal before applying a painted mask. Composition blur changes pixels outside the mask.');
    }
    const trimmedPrompt = prompt.trim();
    const editInput = await renderAiTransformEditInput({
        draft,
        adjustments,
        referenceImages,
        render,
    });
    const editResult = await editImage({
        credential: imageCredential,
        model,
        prompt: trimmedPrompt,
        sourceImage: editInput.sourceImage,
        sourceDimensions: {
            width: editInput.targetPlan.targetBounds.width,
            height: editInput.targetPlan.targetBounds.height,
        },
        compositionContextImage: editInput.compositionContextImage,
        referenceImages: editInput.referenceImages,
        maskImage,
        quality: 'medium',
    });
    const { targetPlan, sourceImage } = editInput;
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
            prompt: trimmedPrompt,
            model,
            costLedger: editResult.costLedger,
            transformMask,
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
    };
}
