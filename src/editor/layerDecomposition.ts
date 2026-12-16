import { isRasterLayer } from '../db/types';
import { imageWorkflow } from '../image-workflow/ImageWorkflow';
import { fileToDataURL } from '../utils/file';
import { QWEN_IMAGE_LAYERED_IMAGE_MODEL } from '../utils/openaiModels';
import { renderAiTransformTarget } from './aiTransform';
import { getCombinedLayerBounds, insertDecomposedLayers, planAiTransformTarget, type AiTransformTargetPlan, type EditorDraft } from './layers';

export type DecompositionTarget = 'composition' | 'selected';

export function planLayerDecompositionTarget(draft: EditorDraft, mode: DecompositionTarget): AiTransformTargetPlan | null {
    if (mode === 'composition') {
        const plan = planAiTransformTarget({ ...draft, selectedLayerIds: [] });
        return plan.targetLayerIds.length ? plan : null;
    }

    if (draft.selectedLayerIds.length !== 1) return null;
    const [id] = draft.selectedLayerIds;
    const layer = draft.layerStack.layers.find((layer) => layer.id === id && layer.visible);
    if (!layer || !isRasterLayer(layer)) return null;
    const targetBounds = getCombinedLayerBounds(draft.layerStack, [id]);
    if (!targetBounds) return null;

    return {
        mode: 'selected-layers',
        targetLayerIds: [id],
        targetBounds,
        requiresCompositionContext: false,
        metadata: { targetMode: 'selected-layers', targetLayerCount: 1, targetIncludesBaseLayer: layer.kind === 'base' },
    };
}

export async function runLayerDecomposition({ draft, plan, credential, layerCount, steps, signal }: {
    draft: EditorDraft;
    plan: AiTransformTargetPlan;
    credential: string;
    layerCount: number;
    steps?: number;
    signal: AbortSignal;
}): Promise<EditorDraft> {
    const { width, height } = plan.targetBounds;
    const sourceDimensions = { width, height };
    const sourceImage = await renderAiTransformTarget(draft, plan);
    signal.throwIfAborted();
    const result = await imageWorkflow.decompose({ credential, sourceImage, sourceDimensions, layerCount, steps, signal });
    await Promise.all([result.reconstruction, ...result.layers].map(async (url) => {
        const image = new Image();
        image.src = url;
        try {
            await image.decode();
        } catch {
            throw new Error('Qwen-Image-Layered returned a PNG that could not be decoded. The composition was kept.');
        }
    }));
    signal.throwIfAborted();

    const { layers, layerStack } = insertDecomposedLayers(draft.layerStack, plan.targetLayerIds, result.layers,
        () => crypto.randomUUID(), plan.targetBounds);
    const topLayer = layers.at(-1);
    if (!topLayer) throw new Error('Qwen-Image-Layered returned no editable layers.');
    return {
        ...draft,
        layerStack,
        selectedLayerIds: [topLayer.id],
        primarySelectedLayerId: topLayer.id,
        pendingAiTransforms: [...(draft.pendingAiTransforms ?? []), {
            ...plan.metadata,
            aiEditPrompt: '',
            aiEditModel: QWEN_IMAGE_LAYERED_IMAGE_MODEL,
            resultLayerIds: layers.map((layer) => layer.id).reverse(),
            localRun: result.localRun,
            localRunInputs: result.localRun ? {
                target: await fileToDataURL(sourceImage),
                targetDimensions: sourceDimensions,
                references: [],
            } : undefined,
        }],
    };
}
