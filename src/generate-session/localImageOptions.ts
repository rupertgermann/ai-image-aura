import type { LocalImageModelRoute } from '../local-images/LocalImageCapabilities';
import { parseFluxImageBoxes, type LocalImageOptions } from '../local-images/LocalImageRun';
import { IDEOGRAM_4_6_DEV_IMAGE_MODEL, type ImageModelSlug } from '../utils/openaiModels';

export function getLocalPromptMode(model: ImageModelSlug, route?: LocalImageModelRoute, options?: LocalImageOptions) {
    return options?.promptMode ?? (model === IDEOGRAM_4_6_DEV_IMAGE_MODEL && route?.features.magicPrompt ? 'magic' : 'plain');
}

export function withFluxImageBoxes(options?: LocalImageOptions, fluxBoxesText?: string): LocalImageOptions | undefined {
    if (fluxBoxesText === undefined) return options;
    if (!fluxBoxesText.trim()) return { ...options, fluxBoxes: undefined };

    let value: unknown;
    try {
        value = JSON.parse(fluxBoxesText);
    } catch {
        throw new Error('Enter the FLUX bounding boxes as a valid JSON array.');
    }
    return { ...options, fluxBoxes: parseFluxImageBoxes(value) };
}
