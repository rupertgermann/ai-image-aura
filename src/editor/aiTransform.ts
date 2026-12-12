import { mergeApiCostLedgers } from '../costs/apiCost';
import type { ApiCostLedger, ArchiveLayerStack } from '../db/types';
import { getImageModelReferenceLimitMessage } from '../image-models/ImageModelControls';
import type { EditorLineageTransformMaskAsset } from '../lineage/editorLineageMetadata';
import type { EditorLocalRunInputs } from '../lineage/localRunInputs';
import type { LocalImageRun } from '../local-images/LocalImageRun';
import { IMAGE_MODEL_REGISTRY, LOCAL_PROVIDER, type ImageModelSlug } from '../utils/openaiModels';
import { fileToDataURL } from '../utils/file';
import {
    insertAiResultLayer,
    planAiTransformTarget,
    DEFAULT_ADJUSTMENTS,
    type AiTransformTargetPlan,
    type EditorAdjustments,
    type EditorDraft,
    type LayerBounds,
} from './layers';
import { renderLayerStackToBlob } from './renderLayerStack';

export type AiTransformRenderer = (
    layerStack: ArchiveLayerStack,
    adjustments: EditorAdjustments,
    bounds: LayerBounds,
) => Promise<Blob>;

export interface RenderAiTransformEditInputOptions {
    draft: EditorDraft;
    adjustments: EditorAdjustments;
    referenceImages: File[];
    render?: AiTransformRenderer;
}

export interface RenderedAiTransformEditInput {
    targetPlan: AiTransformTargetPlan;
    sourceImage: Blob;
    compositionContextImage: File | null;
    referenceImages: File[];
}

export interface AiTransformProvenanceInput {
    prompt: string;
    model: ImageModelSlug;
    costLedger?: ApiCostLedger;
    transformMask?: EditorLineageTransformMaskAsset | null;
    localRun?: LocalImageRun;
    localRunInputs?: EditorLocalRunInputs;
}

export function getAiTransformReferenceWarning(model: ImageModelSlug, referenceCount: number, draft: EditorDraft | null): string | null {
    const reservedImageCount = IMAGE_MODEL_REGISTRY[model].provider === LOCAL_PROVIDER && draft
        ? 1 + Number(planAiTransformTarget(draft).requiresCompositionContext)
        : 0;
    return getImageModelReferenceLimitMessage(model, referenceCount, 'AI transforms', reservedImageCount);
}

export async function renderAiTransformEditInput({
    draft,
    adjustments,
    referenceImages,
    render = renderLayerStackToBlob,
}: RenderAiTransformEditInputOptions): Promise<RenderedAiTransformEditInput> {
    const targetPlan = planAiTransformTarget(draft);
    const sourceImage = await renderAiTransformTarget(draft, targetPlan, render);
    const compositionContextImage = targetPlan.requiresCompositionContext
        ? blobToFile(
            await render(draft.layerStack, adjustments, getWholeCompositionBounds(draft.layerStack)),
            'composition-context.png',
        )
        : null;

    return {
        targetPlan,
        sourceImage,
        compositionContextImage,
        referenceImages,
    };
}

export function renderAiTransformTarget(
    draft: EditorDraft,
    targetPlan: AiTransformTargetPlan,
    render: AiTransformRenderer = renderLayerStackToBlob,
) {
    const sourceLayerStack = buildAiTransformSourceLayerStack(draft.layerStack, targetPlan);
    // Composition adjustments remain editable and apply once to the returned layers.
    return render(sourceLayerStack, DEFAULT_ADJUSTMENTS, targetPlan.targetBounds);
}

export function applyAiTransformResultToDraft(
    draft: EditorDraft,
    targetPlan: AiTransformTargetPlan,
    resultUrl: string,
    makeId: () => string,
    provenanceInput?: AiTransformProvenanceInput,
): EditorDraft {
    const result = insertAiResultLayer(
        draft.layerStack, targetPlan.targetLayerIds, resultUrl, makeId, targetPlan.targetBounds,
        provenanceInput?.transformMask ? 'overlay' : 'replace',
    );

    return {
        ...draft,
        layerStack: result.layerStack,
        selectedLayerIds: [result.layerId],
        primarySelectedLayerId: result.layerId,
        pendingAiTransforms: provenanceInput
            ? [...(draft.pendingAiTransforms ?? []), {
                aiEditPrompt: provenanceInput.prompt,
                aiEditModel: provenanceInput.model,
                ...(provenanceInput.costLedger ? { costLedger: provenanceInput.costLedger } : {}),
                ...(provenanceInput.transformMask ? { transformMask: provenanceInput.transformMask } : {}),
                ...(provenanceInput.localRun ? { localRun: provenanceInput.localRun } : {}),
                ...(provenanceInput.localRunInputs ? { localRunInputs: provenanceInput.localRunInputs } : {}),
                ...targetPlan.metadata,
                resultLayerIds: [result.layerId],
            }]
            : draft.pendingAiTransforms,
    };
}

export function getAiTransformSaveProvenance(draft: EditorDraft) {
    const results = new Map(draft.layerStack.layers
        .filter((layer) => layer.kind === 'ai-result')
        .map((layer) => [layer.id, layer]));
    const retained = draft.pendingAiTransforms?.flatMap((edit) => {
        const layer = edit.resultLayerIds.map((id) => results.get(id)).find((candidate) => candidate !== undefined);
        return layer ? [{ ...edit, aiResultLayerId: layer.id, aiResultLayerName: layer.name }] : [];
    }) ?? [];
    const latest = retained.at(-1);
    if (!latest) return null;

    // One lineage step describes the latest retained edit but accounts for every retained request.
    return {
        ...latest,
        costLedger: mergeApiCostLedgers(...retained.map((edit) => edit.costLedger)),
    };
}

function buildAiTransformSourceLayerStack(
    layerStack: ArchiveLayerStack,
    targetPlan: AiTransformTargetPlan,
): ArchiveLayerStack {
    if (targetPlan.mode === 'whole-composition') {
        return layerStack;
    }

    const targetIds = new Set(targetPlan.targetLayerIds);
    return {
        ...layerStack,
        layers: layerStack.layers.filter((layer) => targetIds.has(layer.id)),
    };
}

function getWholeCompositionBounds(layerStack: ArchiveLayerStack): LayerBounds {
    return {
        x: 0,
        y: 0,
        width: layerStack.canvasWidth,
        height: layerStack.canvasHeight,
    };
}

function blobToFile(blob: Blob, name: string) {
    return new File([blob], name, { type: blob.type || 'image/png' });
}

export async function blobToTransformMaskAsset(maskImage: Blob, targetLayerIds?: string[]): Promise<EditorLineageTransformMaskAsset> {
    return {
        assetId: null,
        dataUrl: await fileToDataURL(maskImage),
        mimeType: maskImage.type || 'image/png',
        ...(targetLayerIds ? { targetLayerIds } : {}),
    };
}
