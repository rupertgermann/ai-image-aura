export const OPENAI_PROVIDER = 'openai';
export const GOOGLE_PROVIDER = 'google';
export const LOCAL_PROVIDER = 'local';

export type Provider = typeof OPENAI_PROVIDER | typeof GOOGLE_PROVIDER | typeof LOCAL_PROVIDER;

export function getProviderLabel(provider: Provider): string {
    switch (provider) {
        case OPENAI_PROVIDER: return 'OpenAI';
        case GOOGLE_PROVIDER: return 'Google';
        case LOCAL_PROVIDER: return 'Local server';
        default: return assertNever(provider);
    }
}

export function assertNever(value: never): never {
    throw new Error(`Unexpected value: ${value}`);
}

export const OPENAI_IMAGE_MODEL = 'gpt-image-2.6-flare';
export const OPENAI_SUNBURST_IMAGE_MODEL = 'gpt-image-2.6-sunburst';
export const NANO_BANANA_PRO_IMAGE_MODEL = 'nano-banana-pro';
export const QWEN_IMAGE_2_1_IMAGE_MODEL = 'qwen-image-2.1';
export const FLUX_2_KLEIN_4B_IMAGE_MODEL = 'flux-2-klein-4b';
export const DEFAULT_IMAGE_MODEL = OPENAI_IMAGE_MODEL;
export const OPENAI_RESPONSES_MODEL = 'gpt-6.2-sol';
export const GEMINI_FLASH_REASONING_MODEL = 'gemini-2.5-flash';
export const LOCAL_REASONING_MODEL = 'local-vision';

export type NanoBananaAspectRatio = '1:1' | '2:3' | '3:2' | '3:4' | '4:3' | '4:5' | '5:4' | '9:16' | '16:9' | '21:9';
export type NanoBananaImageSize = '1K' | '2K' | '4K';
export type LocalAspectRatio = '1:1' | '4:3' | '3:4' | '3:2' | '2:3' | '16:9' | '9:16';
export type LocalImageSize = '768' | '1K' | '2K';

export interface ImageModelConfig {
    slug: string;
    provider: Provider;
    apiModel: string;
    label: string;
    endpoints: {
        generate: string;
        edit: string;
    };
    capabilities: {
        transformMask: boolean;
        partialImageStreaming: boolean;
    };
}

const OPENAI_IMAGE_CONFIG = {
    provider: OPENAI_PROVIDER,
    endpoints: {
        generate: 'https://api.openai.com/v1/images/generations',
        edit: 'https://api.openai.com/v1/images/edits',
    },
    capabilities: {
        transformMask: true,
        partialImageStreaming: true,
    },
} as const;

export const IMAGE_MODEL_REGISTRY = {
    [OPENAI_IMAGE_MODEL]: {
        ...OPENAI_IMAGE_CONFIG,
        slug: OPENAI_IMAGE_MODEL,
        apiModel: OPENAI_IMAGE_MODEL,
        label: 'GPT Image 2.6 Flare',
    },
    [OPENAI_SUNBURST_IMAGE_MODEL]: {
        ...OPENAI_IMAGE_CONFIG,
        slug: OPENAI_SUNBURST_IMAGE_MODEL,
        apiModel: OPENAI_SUNBURST_IMAGE_MODEL,
        label: 'GPT Image 2.6 Sunburst',
    },
    [NANO_BANANA_PRO_IMAGE_MODEL]: {
        slug: NANO_BANANA_PRO_IMAGE_MODEL,
        provider: GOOGLE_PROVIDER,
        apiModel: 'gemini-3-pro-image-preview',
        label: 'Nano Banana Pro',
        endpoints: {
            generate: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3-pro-image-preview:generateContent',
            edit: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3-pro-image-preview:generateContent',
        },
        capabilities: {
            transformMask: false,
            partialImageStreaming: false,
        },
    },
    [QWEN_IMAGE_2_1_IMAGE_MODEL]: {
        slug: QWEN_IMAGE_2_1_IMAGE_MODEL,
        provider: LOCAL_PROVIDER,
        apiModel: QWEN_IMAGE_2_1_IMAGE_MODEL,
        label: 'Qwen Image 2.1',
        endpoints: {
            generate: '/v1/images/generations',
            edit: '/v1/images/edits',
        },
        capabilities: {
            transformMask: false,
            partialImageStreaming: false,
        },
    },
    [FLUX_2_KLEIN_4B_IMAGE_MODEL]: {
        slug: FLUX_2_KLEIN_4B_IMAGE_MODEL,
        provider: LOCAL_PROVIDER,
        apiModel: FLUX_2_KLEIN_4B_IMAGE_MODEL,
        label: 'FLUX.2 klein 4B',
        endpoints: {
            generate: '/v1/images/generations',
            edit: '/v1/images/edits',
        },
        capabilities: {
            transformMask: false,
            partialImageStreaming: false,
        },
    },
} as const satisfies Record<string, ImageModelConfig>;

export type ImageModelSlug = keyof typeof IMAGE_MODEL_REGISTRY;

const RETIRED_IMAGE_MODELS = {
    'gpt-image-2': { label: 'GPT Image 2 (retired)', replacement: OPENAI_IMAGE_MODEL },
    'gpt-image-2.5-flare': { label: 'GPT Image 2.5 Flare (retired)', replacement: OPENAI_IMAGE_MODEL },
    'gpt-image-2.5-sunburst': { label: 'GPT Image 2.5 Sunburst (retired)', replacement: OPENAI_SUNBURST_IMAGE_MODEL },
} as const satisfies Record<string, { label: string; replacement: ImageModelSlug }>;

export type RetiredImageModelSlug = keyof typeof RETIRED_IMAGE_MODELS;
export type StoredImageModelSlug = ImageModelSlug | RetiredImageModelSlug;

export function isRetiredImageModelSlug(value: unknown): value is RetiredImageModelSlug {
    return typeof value === 'string' && Object.hasOwn(RETIRED_IMAGE_MODELS, value);
}

export function isStoredImageModelSlug(value: unknown): value is StoredImageModelSlug {
    return isImageModelSlug(value) || isRetiredImageModelSlug(value);
}

export function sanitizeImageModel(value: unknown): ImageModelSlug {
    if (isImageModelSlug(value)) return value;
    return isRetiredImageModelSlug(value) ? RETIRED_IMAGE_MODELS[value].replacement : DEFAULT_IMAGE_MODEL;
}

export function getImageModelLabel(slug: string): string {
    if (isImageModelSlug(slug)) return IMAGE_MODEL_REGISTRY[slug].label;
    return isRetiredImageModelSlug(slug) ? RETIRED_IMAGE_MODELS[slug].label : slug;
}

export const REASONING_MODEL_REGISTRY = {
    [OPENAI_RESPONSES_MODEL]: {
        slug: OPENAI_RESPONSES_MODEL,
        provider: OPENAI_PROVIDER,
        apiModel: OPENAI_RESPONSES_MODEL,
        label: 'GPT-6.2 Sol',
        endpoint: 'https://api.openai.com/v1/responses',
    },
    [GEMINI_FLASH_REASONING_MODEL]: {
        slug: GEMINI_FLASH_REASONING_MODEL,
        provider: GOOGLE_PROVIDER,
        apiModel: GEMINI_FLASH_REASONING_MODEL,
        label: 'Gemini 2.5 Flash',
        endpoint: `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_FLASH_REASONING_MODEL}:generateContent`,
    },
    [LOCAL_REASONING_MODEL]: {
        slug: LOCAL_REASONING_MODEL,
        provider: LOCAL_PROVIDER,
        label: 'Local vision model',
    },
} as const;

export type ReasoningModelSlug = keyof typeof REASONING_MODEL_REGISTRY;
export type HostedReasoningModelSlug = Exclude<ReasoningModelSlug, typeof LOCAL_REASONING_MODEL>;
export type ReasoningModelConfig = (typeof REASONING_MODEL_REGISTRY)[ReasoningModelSlug];
export type StoredReasoningModelSlug = ReasoningModelSlug | 'gpt-5.4' | 'gpt-6-sol';

export function resolveImageModelConfig(slug: string = DEFAULT_IMAGE_MODEL): ImageModelConfig {
    if (!isImageModelSlug(slug)) {
        throw new Error(`Unknown image model: ${slug}`);
    }

    return IMAGE_MODEL_REGISTRY[slug];
}

export function isImageModelSlug(value: unknown): value is ImageModelSlug {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(IMAGE_MODEL_REGISTRY, value);
}

export function resolveReasoningModelConfig(slug: string = OPENAI_RESPONSES_MODEL): ReasoningModelConfig {
    if (!isReasoningModelSlug(slug)) {
        throw new Error(`Unknown reasoning model: ${slug}`);
    }

    return REASONING_MODEL_REGISTRY[slug];
}

export function isReasoningModelSlug(value: unknown): value is ReasoningModelSlug {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(REASONING_MODEL_REGISTRY, value);
}

export function isStoredReasoningModelSlug(value: unknown): value is StoredReasoningModelSlug {
    return isReasoningModelSlug(value) || value === 'gpt-5.4' || value === 'gpt-6-sol';
}

export function sanitizeReasoningModel(value: unknown): ReasoningModelSlug {
    return isReasoningModelSlug(value) ? value : OPENAI_RESPONSES_MODEL;
}
