import type { ArchiveImage } from '../db/types';
import { parseActualImageParameters } from '../db/actualImageParameters';
import { DEFAULT_GENERATE_DRAFT, sanitizeGenerateDraft, type GenerateDraft, type GenerateLineageSource } from '../generate-session/GenerateSession';
import { NANO_BANANA_PRO_IMAGE_MODEL, OPENAI_IMAGE_MODEL, OPENAI_SUNBURST_IMAGE_MODEL, QWEN_IMAGE_2_1_IMAGE_MODEL, QWEN_IMAGE_LAYERED_IMAGE_MODEL, FLUX_2_KLEIN_4B_IMAGE_MODEL, assertNever, isStoredImageModelSlug, isNewLocalImageModelSlug, sanitizeImageModel, type ImageModelSlug } from '../utils/openaiModels';
import { sanitizeImageModelControls } from '../image-models/ImageModelControls';
import type { LineageStep } from './LineageStore';
import { readLineageImageModel } from './generateLineageMetadata';
import { readAutopilotGenerateReplayMetadata } from './autopilotLineageMetadata';
import {
    readEditorLineageAiTransformTarget,
    readEditorLineageEditPrompt,
    readEditorLineageImageModel,
    readEditorLineageLayers,
    readEditorLineageLocalRun,
    readEditorLineageTransformMask,
} from './editorLineageMetadata';
import { dataURLtoFile } from '../utils/file';
import { parseLocalImageReplay, type LocalImageOptions, type LocalImageReplay } from '../local-images/LocalImageRun';
import { readEditorLocalRunInputs, type EditorLocalRunInputs } from './localRunInputs';

type ReplayableStep = Pick<LineageStep, 'stepType'>;
type GenerateReplayImageModel = NonNullable<ReturnType<typeof readLineageImageModel>>;

export interface EditorReplay {
    prompt: string | null;
    model: ImageModelSlug | null;
    mask?: { image: File | null; target: EditorReplayMaskTarget };
    localOptions?: LocalImageOptions;
    localReplay?: LocalImageReplay;
    localRunInputs?: EditorLocalRunInputs;
    localTargetLayerId?: string | null;
}

type EditorReplayMaskTarget =
    | { kind: 'whole-composition' }
    | { kind: 'selected-layers'; layerIds: [string, ...string[]] }
    | { kind: 'legacy' };

type GenerateReplayMetadata = ReturnType<typeof readAutopilotGenerateReplayMetadata>;

export function isGenerateReplayable(step: ReplayableStep) {
    return step.stepType === 'generation' || step.stepType === 'reference-generation' || step.stepType === 'autopilot-iteration';
}

export function isEditorReplayable(step: ReplayableStep) {
    return step.stepType === 'ai-edit' || step.stepType === 'save-as-copy';
}

export function buildEditorReplay(step: LineageStep): EditorReplay | null {
    if (!isEditorReplayable(step)) {
        return null;
    }

    const transformMask = readEditorLineageTransformMask(step.metadata);
    const dataUrl = transformMask?.dataUrl;
    const targetMode = readEditorLineageAiTransformTarget(step.metadata).mode;
    const resultId = readEditorLineageLayers(step.metadata).aiResultLayer?.id;
    const [firstLayerId, ...otherLayerIds] = [
        ...(transformMask?.targetLayerIds ?? []),
        ...(resultId ? [resultId] : []),
    ];
    const target: EditorReplayMaskTarget = targetMode === 'whole-composition' ? { kind: 'whole-composition' }
        : targetMode === 'selected-layers' && firstLayerId
            ? { kind: 'selected-layers', layerIds: [firstLayerId, ...otherLayerIds] }
            : { kind: 'legacy' };

    const model = readEditorLineageImageModel(step.metadata)?.slug;
    const localRun = readEditorLineageLocalRun(step.metadata);
    const localRunInputs = readEditorLocalRunInputs(step.metadata.localRunInputs);
    if (localRun && (!localRunInputs || localRun.model === QWEN_IMAGE_LAYERED_IMAGE_MODEL)) return null;

    return {
        prompt: localRun?.originalPrompt ?? readEditorLineageEditPrompt(step.metadata),
        model: localRun?.model ?? (model ? sanitizeImageModel(model) : null),
        ...(transformMask ? {
            mask: { image: dataUrl ? dataURLtoFile(dataUrl, 'transform-mask.png') : null, target },
        } : {}),
        ...(localRun && localRunInputs ? {
            localOptions: localRun.options,
            localReplay: parseLocalImageReplay(localRun) ?? undefined,
            localRunInputs,
            ...(targetMode === 'selected-layers' ? { localTargetLayerId: resultId ?? null } : {}),
        } : {}),
    };
}

export function buildGenerateReplay(image: ArchiveImage | null, step: LineageStep): {
    draft: GenerateDraft;
    lineageSource: GenerateLineageSource;
} {
    const replayMetadata = readGenerateReplayMetadata(step);
    const typedImageModel = replayMetadata.imageModel;
    const model = sanitizeImageModel(typedImageModel?.slug ?? replayMetadata.model ?? image?.model);
    const replayAspectRatio = replayMetadata.aspectRatio ?? image?.aspectRatio;
    const actualParameters = parseActualImageParameters(step.metadata.actualParameters);
    const localRun = actualParameters?.localRun?.model === model ? actualParameters.localRun : null;

    return {
        draft: sanitizeGenerateDraft({
            ...DEFAULT_GENERATE_DRAFT,
            model,
            prompt: localRun?.originalPrompt ?? replayMetadata.prompt ?? image?.prompt ?? '',
            style: replayMetadata.style ?? image?.style ?? 'none',
            lighting: replayMetadata.lighting ?? image?.lighting ?? 'none',
            palette: replayMetadata.palette ?? image?.palette ?? 'none',
            ...resolveReplayControls(model, typedImageModel, replayMetadata, image, replayAspectRatio),
            ...(localRun ? {
                localOptions: localRun.options,
                localReplay: parseLocalImageReplay(localRun) ?? undefined,
            } : {}),
            isSaved: false,
        }),
        lineageSource: {
            archiveImageId: step.archiveImageId,
            stepId: step.id,
        },
    };
}

function resolveReplayControls(
    model: ImageModelSlug,
    typedImageModel: GenerateReplayImageModel | null,
    metadata: GenerateReplayMetadata,
    image: ArchiveImage | null,
    replayAspectRatio: string | undefined,
): Pick<GenerateDraft, 'gptImage' | 'nanoBananaPro' | 'qwenImage2_1' | 'flux2Klein4b' | 'localImage'> {
    const defaults = {
        gptImage: DEFAULT_GENERATE_DRAFT.gptImage,
        nanoBananaPro: DEFAULT_GENERATE_DRAFT.nanoBananaPro,
        qwenImage2_1: DEFAULT_GENERATE_DRAFT.qwenImage2_1,
        flux2Klein4b: DEFAULT_GENERATE_DRAFT.flux2Klein4b,
    };
    if (isNewLocalImageModelSlug(model)) {
        const controls = typedImageModel?.slug === model ? typedImageModel.controls : {
            aspectRatio: replayAspectRatio,
            imageSize: metadata.imageSize ?? image?.quality,
        };
        return { ...defaults, localImage: { ...sanitizeImageModelControls(model, controls), batchSize: 1 } };
    }
    switch (model) {
        case OPENAI_SUNBURST_IMAGE_MODEL:
        case OPENAI_IMAGE_MODEL:
            return { ...defaults, gptImage: resolveGptImageReplayControls(typedImageModel, metadata, image, replayAspectRatio) };
        case NANO_BANANA_PRO_IMAGE_MODEL:
            return { ...defaults, nanoBananaPro: resolveNanoBananaReplayControls(typedImageModel, metadata, image, replayAspectRatio) };
        case QWEN_IMAGE_2_1_IMAGE_MODEL:
            return { ...defaults, qwenImage2_1: resolveQwenReplayControls(typedImageModel, metadata, image, replayAspectRatio) };
        case FLUX_2_KLEIN_4B_IMAGE_MODEL:
            return { ...defaults, flux2Klein4b: resolveKleinReplayControls(typedImageModel, metadata, image, replayAspectRatio) };
        default: return assertNever(model);
    }
}

function readGenerateReplayMetadata(step: LineageStep): GenerateReplayMetadata {
    if (step.stepType === 'autopilot-iteration') {
        return readAutopilotGenerateReplayMetadata(step.metadata);
    }

    return {
        imageModel: readLineageImageModel(step.metadata),
        model: isStoredImageModelSlug(step.metadata.model) ? step.metadata.model : null,
        prompt: asString(step.metadata.prompt),
        style: asString(step.metadata.style),
        lighting: asString(step.metadata.lighting),
        palette: asString(step.metadata.palette),
        quality: step.metadata.quality,
        aspectRatio: asString(step.metadata.aspectRatio),
        imageSize: step.metadata.imageSize,
        background: step.metadata.background,
    };
}

function resolveGptImageReplayControls(
    typedImageModel: GenerateReplayImageModel | null,
    metadata: GenerateReplayMetadata,
    image: ArchiveImage | null,
    replayAspectRatio: string | undefined,
) {
    if (typedImageModel && 'quality' in typedImageModel.controls) {
        return typedImageModel.controls;
    }

    return sanitizeImageModelControls(OPENAI_IMAGE_MODEL, {
        quality: metadata.quality ?? image?.quality,
        size: replayAspectRatio,
        background: metadata.background ?? image?.background,
    });
}

function resolveNanoBananaReplayControls(
    typedImageModel: GenerateReplayImageModel | null,
    metadata: GenerateReplayMetadata,
    image: ArchiveImage | null,
    replayAspectRatio: string | undefined,
) {
    if (typedImageModel?.slug === NANO_BANANA_PRO_IMAGE_MODEL) {
        return typedImageModel.controls;
    }

    return sanitizeImageModelControls(NANO_BANANA_PRO_IMAGE_MODEL, {
        aspectRatio: replayAspectRatio,
        imageSize: metadata.imageSize ?? image?.quality,
    });
}

function resolveQwenReplayControls(
    typedImageModel: GenerateReplayImageModel | null,
    metadata: GenerateReplayMetadata,
    image: ArchiveImage | null,
    replayAspectRatio: string | undefined,
) {
    if (typedImageModel?.slug === QWEN_IMAGE_2_1_IMAGE_MODEL) {
        return typedImageModel.controls;
    }

    return sanitizeImageModelControls(QWEN_IMAGE_2_1_IMAGE_MODEL, {
        aspectRatio: replayAspectRatio,
        imageSize: metadata.imageSize ?? image?.quality,
        background: metadata.background ?? image?.background,
    });
}

function resolveKleinReplayControls(
    typedImageModel: GenerateReplayImageModel | null,
    metadata: GenerateReplayMetadata,
    image: ArchiveImage | null,
    replayAspectRatio: string | undefined,
) {
    if (typedImageModel?.slug === FLUX_2_KLEIN_4B_IMAGE_MODEL) {
        return typedImageModel.controls;
    }

    return sanitizeImageModelControls(FLUX_2_KLEIN_4B_IMAGE_MODEL, {
        aspectRatio: replayAspectRatio,
        imageSize: metadata.imageSize ?? image?.quality,
    });
}

function asString(value: unknown) {
    return typeof value === 'string' && value.length > 0 ? value : null;
}
