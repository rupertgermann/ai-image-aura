import type { ImageProviderRequest } from '../image-workflow/ImageProvider';
import {
    FLUX_3_IMAGE_KLEIN_IMAGE_MODEL,
    IDEOGRAM_4_6_DEV_IMAGE_MODEL,
    MINIMAX_H3_IMAGE_MODEL,
    MOSS_IMAGE_SFT_IMAGE_MODEL,
    type NewLocalImageModelSlug,
} from '../utils/openaiModels';
import { planFluxCaption } from './FluxImageBoxes';
import type { LocalImageModelRoute } from './LocalImageCapabilities';
import { expandFluxImageCaption, validateStructuredImagePrompt, type LocalImageDimensions } from './LocalImagePrompts';
import { parseLocalImageOptions, type LocalImageOptions, type LocalImageReplay } from './LocalImageRun';

export async function prepareLocalImageRequest({
    request,
    model,
    route,
    referenceEdit,
    fetchImpl,
}: {
    request: ImageProviderRequest;
    model: NewLocalImageModelSlug;
    route: LocalImageModelRoute;
    referenceEdit: boolean;
    fetchImpl: typeof fetch;
}) {
    const requested = parseLocalImageOptions(request.local?.options ?? {});
    if (!requested) throw new Error('Review the local image settings. One or more values are invalid.');
    if (requested.steps !== undefined && !route.features.samplingSteps) {
        throw new Error(`${request.model.label} uses a fixed step count on this runtime. Clear Steps to use its preset.`);
    }
    const replay = request.local?.replay;
    if (replay) requireReplayRuntime(route, replay);

    const ideogram = model === IDEOGRAM_4_6_DEV_IMAGE_MODEL;
    const promptMode = requested.promptMode ?? (route.features.magicPrompt ? 'magic' : 'plain');
    const customDimensions = validateSize(model, requested);
    const defaultDimensions = ideogram && referenceEdit ? undefined : readRequestedSize(request.size);
    const dimensions = customDimensions ?? (model === MINIMAX_H3_IMAGE_MODEL
        ? validateSize(model, defaultDimensions ?? { width: 1024, height: 1024 })
        : defaultDimensions);
    const images = request.referenceImages ?? [];
    const size = dimensions ? `${dimensions.width}x${dimensions.height}` : undefined;
    const sourceDimensions = request.local?.sourceDimensions;

    if (ideogram) {
        validateIdeogramOptions({ route, requested, promptMode, replay, referenceEdit, dimensions, sourceDimensions });
    } else {
        const { guidanceScale, negativePrompt, mu, std, alpha, adapter, snapback } = requested;
        if ([guidanceScale, negativePrompt, mu, std, alpha, adapter, snapback].some((value) => value !== undefined)) {
            throw new Error(`${request.model.label} uses the installed runtime's sampling preset.`);
        }
        if (promptMode === 'magic') throw new Error(`${request.model.label} does not offer Ideogram Magic Prompt.`);
    }
    if (requested.fluxBoxes?.length && model !== FLUX_3_IMAGE_KLEIN_IMAGE_MODEL) {
        throw new Error('FLUX bounding boxes require FLUX 3 Image Klein.');
    }

    let caption = replay?.effectiveCaption ?? request.prompt;
    let structured = promptMode === 'json';
    if (structured) validateStructuredImagePrompt(model, caption, dimensions);
    if (model === FLUX_3_IMAGE_KLEIN_IMAGE_MODEL) {
        if (replay) {
            structured = planFluxCaption(caption, undefined, images.length).finished === true;
        } else {
            const expanded = await expandFluxImageCaption({
                prompt: caption,
                boxes: requested.fluxBoxes,
                images,
                dimensions,
                reasoning: request.local?.reasoning,
                fetchImpl,
            });
            caption = expanded.caption;
            structured = expanded.structured;
        }
    }

    const seed = replay?.seed ?? requested.seed;
    const options: LocalImageOptions = {
        ...requested,
        ...dimensions,
        promptMode,
        ...(seed !== undefined ? { seed } : {}),
        ...(ideogram ? { captionValidation: requested.captionValidation ?? 'strict' } : {}),
        ...(requested.adapter ? {
            adapter: { ...requested.adapter, revision: route.adapters.find(({ id }) => id === requested.adapter?.id)?.revision },
        } : {}),
    };
    return { caption, structured, options, size, dimensions, seed, originalPrompt: request.local?.originalPrompt ?? request.prompt };
}

export function requireReplayRuntime(current: Pick<LocalImageModelRoute, 'runtime' | 'runtimeRevision' | 'weightRevision'>, replay: LocalImageReplay) {
    if (current.runtime !== replay.runtime
        || (replay.runtimeRevision && current.runtimeRevision !== replay.runtimeRevision)
        || (replay.weightRevision && current.weightRevision !== replay.weightRevision)) {
        throw new Error(`The saved image used ${replay.runtime}${replay.runtimeRevision ? ` (${replay.runtimeRevision})` : ''} with ${replay.weightRevision || 'its original weights'}. Select that runtime and weights in Local server settings to replay it.`);
    }
}

function validateIdeogramOptions({ route, requested, promptMode, replay, referenceEdit, dimensions, sourceDimensions }: {
    route: LocalImageModelRoute;
    requested: LocalImageOptions;
    promptMode: NonNullable<LocalImageOptions['promptMode']>;
    replay?: LocalImageReplay;
    referenceEdit: boolean;
    dimensions?: LocalImageDimensions;
    sourceDimensions?: LocalImageDimensions;
}) {
    if (promptMode === 'magic' && !replay && !route.features.magicPrompt) {
        throw new Error('Magic Prompt requires the full local Ideogram adapter with its caption model. Choose plain text or JSON for this runtime.');
    }
    if (requested.snapback === true && !route.features.snapback) {
        throw new Error('Snapback requires the full local Ideogram adapter.');
    }
    if (referenceEdit && !dimensions && sourceDimensions && !route.features.editExactSize) {
        const { width, height } = sourceDimensions;
        if (width % 16 || height % 16) {
            throw new Error('This Ideogram runtime requires 16-pixel alignment. Choose explicit dimensions or select the full local adapter to retain the exact source size.');
        }
    }
    const { mu, std, alpha, guidanceScale, negativePrompt } = requested;
    if ([mu, std, alpha, guidanceScale].some((value) => value !== undefined) && !route.features.advancedSampling) {
        throw new Error('Advanced sampling controls require the full local Ideogram adapter.');
    }
    if (requested.adapter) {
        const adapter = route.features.imageLora ? route.adapters.find(({ id }) => id === requested.adapter?.id) : undefined;
        if (!adapter || (requested.adapter.revision && requested.adapter.revision !== adapter.revision)) {
            throw new Error(`The Ideogram image LoRA ${requested.adapter.id} is unavailable on the selected runtime. Install the saved version or deselect it.`);
        }
        if (negativePrompt && !adapter.captionDropout) throw new Error('Negative prompts require an Ideogram image LoRA trained with caption dropout.');
    } else if (negativePrompt) {
        throw new Error('Negative prompts require an Ideogram image LoRA trained with caption dropout.');
    }
}

function validateSize(model: NewLocalImageModelSlug, { width, height }: LocalImageOptions): LocalImageDimensions | undefined {
    if (width === undefined && height === undefined) return undefined;
    if (width === undefined || height === undefined || !Number.isInteger(width) || !Number.isInteger(height) || width % 16 || height % 16) {
        throw new Error('Enter both width and height in multiples of 16 pixels.');
    }
    if (model === IDEOGRAM_4_6_DEV_IMAGE_MODEL) {
        if (Math.min(width, height) < 256 || Math.max(width, height) > 8192 || width * height > 4096 * 4096
            || Math.max(width, height) > 6 * Math.min(width, height)) {
            throw new Error('Ideogram dimensions must be 256–8192 pixels per side, at most 4096 × 4096 pixels in area and no wider or taller than 6:1.');
        }
    } else {
        const maxArea = model === FLUX_3_IMAGE_KLEIN_IMAGE_MODEL ? 4096 ** 2 : model === MOSS_IMAGE_SFT_IMAGE_MODEL ? 2048 ** 2 : 1152 * 1024;
        if (Math.min(width, height) < 64 || Math.max(width, height) > 4096 || width * height > maxArea) {
            throw new Error('These dimensions exceed the selected local model’s resolution limit.');
        }
    }
    return { width, height };
}

function readRequestedSize(size?: string): LocalImageDimensions | undefined {
    if (!size) return undefined;
    const [width, height] = size.split('x').map(Number);
    return width > 0 && height > 0 ? { width, height } : undefined;
}
