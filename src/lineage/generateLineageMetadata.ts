import type { ActualImageParameters, ApiCostLedger, ArchiveImage } from '../db/types';
import type { GenerateRunDraft } from '../generate-session/GenerateSession';
import {
    buildImageModelArchiveFields,
    sanitizeArchiveImageModelControls,
    sanitizeImageModelControls,
    type GptImageControls,
    type NanoBananaProControls,
    type QwenImage2_1Controls,
    type Flux2Klein4bControls,
    type NewLocalImageControls,
    type ImageModelControls,
} from '../image-models/ImageModelControls';
import {
    DEFAULT_IMAGE_MODEL,
    NANO_BANANA_PRO_IMAGE_MODEL,
    OPENAI_IMAGE_MODEL,
    OPENAI_SUNBURST_IMAGE_MODEL,
    QWEN_IMAGE_2_1_IMAGE_MODEL,
    FLUX_2_KLEIN_4B_IMAGE_MODEL,
    assertNever,
    isRetiredImageModelSlug,
    isStoredImageModelSlug,
    isNewLocalImageModelSlug,
    sanitizeImageModel,
    type ImageModelSlug,
    type RetiredImageModelSlug,
    type StoredImageModelSlug,
    type NewLocalImageModelSlug,
} from '../utils/openaiModels';
import { buildLocalRunInputAssets, type LocalRunInputAssets } from './localRunInputs';

export interface GenerateLineageDimensions {
    width: number;
    height: number;
}

export interface GenerateLineageReferenceImages {
    count: number;
    ids: string[];
}

export type LineageImageModel =
    | {
        slug: typeof OPENAI_IMAGE_MODEL | typeof OPENAI_SUNBURST_IMAGE_MODEL | RetiredImageModelSlug;
        controls: GptImageControls;
    }
    | {
        slug: typeof NANO_BANANA_PRO_IMAGE_MODEL;
        controls: NanoBananaProControls;
    }
    | {
        slug: typeof QWEN_IMAGE_2_1_IMAGE_MODEL;
        controls: QwenImage2_1Controls;
    }
    | {
        slug: typeof FLUX_2_KLEIN_4B_IMAGE_MODEL;
        controls: Flux2Klein4bControls;
    }
    | {
        slug: NewLocalImageModelSlug;
        controls: NewLocalImageControls;
    };

export interface GenerateLineageMetadata extends Record<string, unknown> {
    prompt: string;
    model: StoredImageModelSlug;
    imageModel: LineageImageModel;
    dimensions: GenerateLineageDimensions;
    quality: string;
    aspectRatio: string;
    background: string;
    width: number;
    height: number;
    imageSize: string | null;
    style: string;
    lighting: string;
    palette: string;
    sourceArchiveImageId: string | null;
    actualParameters?: ActualImageParameters;
    costLedger?: ApiCostLedger;
    referenceImages: GenerateLineageReferenceImages;
    referenceCount: number;
    referenceIds: string[];
    localRunInputs?: LocalRunInputAssets;
}

export function buildGenerateLineageMetadata(input: {
    image: ArchiveImage;
    sourceArchiveImageId: string | null;
    runDraft?: GenerateRunDraft | null;
}): GenerateLineageMetadata {
    const storedModel = isStoredImageModelSlug(input.image.model) ? input.image.model : DEFAULT_IMAGE_MODEL;
    const model = sanitizeImageModel(storedModel);
    const controls = getGenerateLineageControls(model, input.image, input.runDraft);
    const archiveFields = buildImageModelArchiveFields(model, controls);
    const width = input.image.width ?? archiveFields.width;
    const height = input.image.height ?? archiveFields.height;
    const referenceIds = (input.image.references ?? []).map((_, index) => createReferenceId(input.image.id, index));

    return {
        prompt: input.image.prompt,
        model: storedModel,
        imageModel: buildLineageImageModel(storedModel, controls),
        dimensions: {
            width,
            height,
        },
        quality: archiveFields.quality,
        aspectRatio: archiveFields.aspectRatio,
        background: archiveFields.background,
        width,
        height,
        imageSize: getLineageImageSize(model, archiveFields.quality),
        style: input.image.style ?? 'none',
        lighting: input.image.lighting ?? 'none',
        palette: input.image.palette ?? 'none',
        sourceArchiveImageId: input.sourceArchiveImageId,
        ...(input.image.actualParameters ? { actualParameters: input.image.actualParameters } : {}),
        // Hosted runs share the existing ZIP asset format with local runs.
        ...(referenceIds.length || input.image.actualParameters?.localRun
            ? { localRunInputs: buildLocalRunInputAssets(input.image.references ?? []) }
            : {}),
        ...(input.image.costLedger ? { costLedger: input.image.costLedger } : {}),
        referenceImages: {
            count: referenceIds.length,
            ids: referenceIds,
        },
        referenceCount: referenceIds.length,
        referenceIds,
    };
}

function getGenerateLineageControls(
    model: ImageModelSlug,
    image: ArchiveImage,
    runDraft: GenerateRunDraft | null | undefined,
): ImageModelControls {
    if (isNewLocalImageModelSlug(model)) {
        return runDraft?.model === model && runDraft.localImage
            ? sanitizeImageModelControls(model, runDraft.localImage)
            : sanitizeArchiveImageModelControls(model, image);
    }
    switch (model) {
        case OPENAI_SUNBURST_IMAGE_MODEL:
        case OPENAI_IMAGE_MODEL: return sanitizeArchiveImageModelControls(model, image);
        case NANO_BANANA_PRO_IMAGE_MODEL: return sanitizeArchiveImageModelControls(model, image);
        case FLUX_2_KLEIN_4B_IMAGE_MODEL: return sanitizeArchiveImageModelControls(model, image);
        case QWEN_IMAGE_2_1_IMAGE_MODEL:
            return runDraft?.model === model
                ? sanitizeImageModelControls(model, runDraft.qwenImage2_1)
                : sanitizeArchiveImageModelControls(model, image);
        default: return assertNever(model);
    }
}

export function readLineageImageModel(metadata: Record<string, unknown>): LineageImageModel | null {
    const imageModel = asRecord(metadata.imageModel);
    if (!imageModel || !isStoredImageModelSlug(imageModel.slug)) {
        return null;
    }

    return buildLineageImageModel(imageModel.slug, imageModel.controls);
}

export function readGenerateLineageReferenceCount(metadata: Record<string, unknown>): number {
    const referenceImages = asRecord(metadata.referenceImages);
    const typedCount = asFiniteNumber(referenceImages?.count);
    if (typedCount !== null) {
        return typedCount;
    }

    return asFiniteNumber(metadata.referenceCount) ?? 0;
}

export function buildLineageImageModel(
    model: StoredImageModelSlug,
    controls: unknown,
): LineageImageModel {
    if (isRetiredImageModelSlug(model)) {
        return { slug: model, controls: sanitizeImageModelControls(OPENAI_IMAGE_MODEL, controls) };
    }
    if (isNewLocalImageModelSlug(model)) {
        return { slug: model, controls: sanitizeImageModelControls(model, controls) };
    }

    switch (model) {
        case OPENAI_SUNBURST_IMAGE_MODEL:
        case OPENAI_IMAGE_MODEL: return { slug: model, controls: sanitizeImageModelControls(model, controls) };
        case NANO_BANANA_PRO_IMAGE_MODEL: return { slug: model, controls: sanitizeImageModelControls(model, controls) };
        case QWEN_IMAGE_2_1_IMAGE_MODEL: return { slug: model, controls: sanitizeImageModelControls(model, controls) };
        case FLUX_2_KLEIN_4B_IMAGE_MODEL: return { slug: model, controls: sanitizeImageModelControls(model, controls) };
        default: return assertNever(model);
    }
}

export function getLineageImageSize(model: ImageModelSlug, quality: string): string | null {
    if (isNewLocalImageModelSlug(model)) return quality;

    switch (model) {
        case OPENAI_SUNBURST_IMAGE_MODEL:
        case OPENAI_IMAGE_MODEL: return null;
        case NANO_BANANA_PRO_IMAGE_MODEL:
        case QWEN_IMAGE_2_1_IMAGE_MODEL:
        case FLUX_2_KLEIN_4B_IMAGE_MODEL: return quality;
        default: return assertNever(model);
    }
}

function createReferenceId(archiveImageId: string, index: number) {
    return `${archiveImageId}:reference:${index}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}

function asFiniteNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
