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
export const Z_IMAGE_TURBO_IMAGE_MODEL = 'z-image-turbo';
export const KREA_2_TURBO_IMAGE_MODEL = 'krea-2-turbo';
export const MOSS_IMAGE_SFT_IMAGE_MODEL = 'moss-image-sft';
export const FLUX_3_IMAGE_KLEIN_IMAGE_MODEL = 'flux-3-image-klein';
export const MINIMAX_H3_IMAGE_MODEL = 'minimax-h3-image';
export const IDEOGRAM_4_6_DEV_IMAGE_MODEL = 'ideogram-4.6-dev';
export const QWEN_IMAGE_LAYERED_IMAGE_MODEL = 'qwen-image-layered';
export const DEFAULT_IMAGE_MODEL = OPENAI_IMAGE_MODEL;
export const OPENAI_RESPONSES_MODEL = 'gpt-6.2-sol';
export const GEMINI_FLASH_REASONING_MODEL = 'gemini-2.5-flash';
export const LOCAL_REASONING_MODEL = 'local-vision';

export type NanoBananaAspectRatio = '1:1' | '2:3' | '3:2' | '3:4' | '4:3' | '4:5' | '5:4' | '9:16' | '16:9' | '21:9';
export type NanoBananaImageSize = '1K' | '2K' | '4K';
export type LocalAspectRatio = '1:1' | '4:3' | '3:4' | '3:2' | '2:3' | '16:9' | '9:16';
export type LocalImageSize = '768' | '1K' | '2K';

export interface ImageModelOperations {
    generation: boolean;
    edits: boolean;
    layerDecomposition: boolean;
    transformMask: boolean;
}

export interface ImageModelConfig {
    slug: string;
    provider: Provider;
    apiModel: string;
    label: string;
    endpoints: {
        generate: string;
        edit: string;
    };
    capabilities: Pick<ImageModelOperations, 'transformMask'> & Partial<Omit<ImageModelOperations, 'transformMask'>> & {
        partialImageStreaming: boolean;
    };
}

const GENERATION_AND_EDITS = { generation: true, edits: true, layerDecomposition: false };

const OPENAI_IMAGE_CONFIG = {
    provider: OPENAI_PROVIDER,
    endpoints: {
        generate: 'https://api.openai.com/v1/images/generations',
        edit: 'https://api.openai.com/v1/images/edits',
    },
    capabilities: {
        ...GENERATION_AND_EDITS,
        transformMask: true,
        partialImageStreaming: true,
    },
} as const;

const LOCAL_IMAGE_ENDPOINTS = {
    generate: '/v1/images/generations',
    edit: '/v1/images/edits',
};

function localImageConfig<Slug extends string>(slug: Slug, label: string, operations: Partial<ImageModelOperations> = {}) {
    return {
        slug,
        provider: LOCAL_PROVIDER,
        apiModel: slug,
        label,
        endpoints: LOCAL_IMAGE_ENDPOINTS,
        capabilities: {
            ...GENERATION_AND_EDITS,
            transformMask: false,
            ...operations,
            partialImageStreaming: false,
        },
    } satisfies ImageModelConfig;
}

const NEW_LOCAL_IMAGE_MODELS = {
    [Z_IMAGE_TURBO_IMAGE_MODEL]: localImageConfig(Z_IMAGE_TURBO_IMAGE_MODEL, 'Z-Image-Turbo', { edits: false }),
    [KREA_2_TURBO_IMAGE_MODEL]: localImageConfig(KREA_2_TURBO_IMAGE_MODEL, 'Krea 2 Turbo', { edits: false }),
    [MOSS_IMAGE_SFT_IMAGE_MODEL]: localImageConfig(MOSS_IMAGE_SFT_IMAGE_MODEL, 'MOSS-Image-SFT', { edits: false }),
    [FLUX_3_IMAGE_KLEIN_IMAGE_MODEL]: localImageConfig(FLUX_3_IMAGE_KLEIN_IMAGE_MODEL, 'FLUX 3 Image Klein'),
    [MINIMAX_H3_IMAGE_MODEL]: localImageConfig(MINIMAX_H3_IMAGE_MODEL, 'MiniMax-H3-Image'),
    [IDEOGRAM_4_6_DEV_IMAGE_MODEL]: localImageConfig(IDEOGRAM_4_6_DEV_IMAGE_MODEL, 'Ideogram 4.6 dev'),
    [QWEN_IMAGE_LAYERED_IMAGE_MODEL]: localImageConfig(QWEN_IMAGE_LAYERED_IMAGE_MODEL, 'Qwen-Image-Layered', {
        generation: false,
        edits: false,
        layerDecomposition: true,
    }),
};

export type NewLocalImageModelSlug = keyof typeof NEW_LOCAL_IMAGE_MODELS;
export type LocalImageModelSlug = NewLocalImageModelSlug | typeof QWEN_IMAGE_2_1_IMAGE_MODEL | typeof FLUX_2_KLEIN_4B_IMAGE_MODEL;

export function isNewLocalImageModelSlug(value: unknown): value is NewLocalImageModelSlug {
    return typeof value === 'string' && Object.hasOwn(NEW_LOCAL_IMAGE_MODELS, value);
}

export function isLocalImageModelSlug(value: unknown): value is LocalImageModelSlug {
    return value === QWEN_IMAGE_2_1_IMAGE_MODEL || value === FLUX_2_KLEIN_4B_IMAGE_MODEL || isNewLocalImageModelSlug(value);
}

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
            ...GENERATION_AND_EDITS,
            transformMask: false,
            partialImageStreaming: false,
        },
    },
    [QWEN_IMAGE_2_1_IMAGE_MODEL]: localImageConfig(QWEN_IMAGE_2_1_IMAGE_MODEL, 'Qwen Image 2.1', { transformMask: true }),
    ...NEW_LOCAL_IMAGE_MODELS,
    [FLUX_2_KLEIN_4B_IMAGE_MODEL]: localImageConfig(FLUX_2_KLEIN_4B_IMAGE_MODEL, 'FLUX.2 klein 4B', { transformMask: true }),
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

export function getImageModelLabel(slug: string | undefined): string {
    if (!slug) return 'Unknown model';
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

export function resolveImageModelConfig(slug: string = DEFAULT_IMAGE_MODEL): (typeof IMAGE_MODEL_REGISTRY)[ImageModelSlug] {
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
