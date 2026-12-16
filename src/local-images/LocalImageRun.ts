import { isLocalImageModelSlug, type LocalImageModelSlug } from '../utils/openaiModels';
import { parseFluxImageBoxes, type FluxImageBox } from './FluxImageBoxes';

export { parseFluxImageBoxes, type FluxImageBox } from './FluxImageBoxes';

export interface LocalImageAdapterSelection {
    id: string;
    strength: number;
    revision?: string;
}

export interface LocalImageOptions {
    promptMode?: 'plain' | 'magic' | 'json';
    captionValidation?: 'strict' | 'warn';
    width?: number;
    height?: number;
    seed?: number;
    steps?: number;
    guidanceScale?: number;
    negativePrompt?: string;
    mu?: number;
    std?: number;
    alpha?: number;
    snapback?: boolean;
    adapter?: LocalImageAdapterSelection;
    fluxBoxes?: FluxImageBox[];
}

export interface LocalImageReplay {
    effectiveCaption: string;
    seed?: number;
    runtime: string;
    runtimeRevision?: string;
    weightRevision?: string;
}

export interface LocalImageActualParameters extends Pick<LocalImageOptions, 'width' | 'height' | 'steps' | 'guidanceScale' | 'negativePrompt' | 'mu' | 'std' | 'alpha' | 'snapback' | 'adapter'> {
    sampler?: string;
    scheduler?: string;
    layerCount?: number;
}

export interface LocalImageRun extends LocalImageReplay {
    model: LocalImageModelSlug;
    originalPrompt: string;
    options: LocalImageOptions;
    actual: LocalImageActualParameters;
    warnings?: string[];
}

const SAMPLING_NUMBER_FIELDS = ['width', 'height', 'steps', 'guidanceScale', 'mu', 'std', 'alpha'] as const;

export function parseLocalImageOptions(value: unknown): LocalImageOptions | null {
    if (!isRecord(value)) return null;

    const options: LocalImageOptions = {};
    for (const key of SAMPLING_NUMBER_FIELDS) {
        if (value[key] === undefined) continue;
        if (!finite(value[key])) return null;
        options[key] = value[key];
    }
    if (value.promptMode !== undefined) {
        if (value.promptMode !== 'plain' && value.promptMode !== 'magic' && value.promptMode !== 'json') return null;
        options.promptMode = value.promptMode;
    }
    if (value.captionValidation !== undefined) {
        if (value.captionValidation !== 'strict' && value.captionValidation !== 'warn') return null;
        options.captionValidation = value.captionValidation;
    }
    if (value.seed !== undefined) {
        if (!isSeed(value.seed)) return null;
        options.seed = value.seed;
    }
    if (value.negativePrompt !== undefined) {
        if (typeof value.negativePrompt !== 'string') return null;
        options.negativePrompt = value.negativePrompt;
    }
    if (value.snapback !== undefined) {
        if (typeof value.snapback !== 'boolean') return null;
        options.snapback = value.snapback;
    }
    if (value.adapter !== undefined) {
        const adapter = parseAdapter(value.adapter);
        if (!adapter) return null;
        options.adapter = adapter;
    }
    if (value.fluxBoxes !== undefined) {
        try {
            options.fluxBoxes = parseFluxImageBoxes(value.fluxBoxes);
        } catch {
            return null;
        }
    }
    return options;
}

export function parseLocalImageReplay(value: unknown): LocalImageReplay | null {
    if (!isRecord(value) || typeof value.effectiveCaption !== 'string' || typeof value.runtime !== 'string' || !value.runtime.trim()
        || (value.seed !== undefined && !isSeed(value.seed))
        || (value.runtimeRevision !== undefined && typeof value.runtimeRevision !== 'string')
        || (value.weightRevision !== undefined && typeof value.weightRevision !== 'string')) return null;
    return {
        effectiveCaption: value.effectiveCaption,
        runtime: value.runtime,
        ...(value.seed !== undefined ? { seed: value.seed } : {}),
        ...(value.runtimeRevision !== undefined ? { runtimeRevision: value.runtimeRevision } : {}),
        ...(value.weightRevision !== undefined ? { weightRevision: value.weightRevision } : {}),
    };
}

export function parseLocalImageRun(value: unknown): LocalImageRun | null {
    if (!isRecord(value) || !isLocalImageModelSlug(value.model) || typeof value.originalPrompt !== 'string') return null;
    const replay = parseLocalImageReplay(value);
    const options = parseLocalImageOptions(value.options);
    const actual = parseLocalImageActualParameters(value.actual);
    if (!replay || !options || !actual) return null;

    const warnings = readStringList(value.warnings);
    return { ...replay, model: value.model, originalPrompt: value.originalPrompt, options, actual, ...(warnings.length ? { warnings } : {}) };
}

export function parseLocalImageActualParameters(value: unknown): LocalImageActualParameters | null {
    if (!isRecord(value)) return null;
    const actual: LocalImageActualParameters = {};
    for (const key of SAMPLING_NUMBER_FIELDS) {
        if (value[key] === undefined) continue;
        if (!finite(value[key])) return null;
        actual[key] = value[key];
    }
    for (const key of ['negativePrompt', 'sampler', 'scheduler'] as const) {
        if (value[key] === undefined) continue;
        if (typeof value[key] !== 'string') return null;
        actual[key] = value[key];
    }
    if (typeof value.snapback === 'boolean') actual.snapback = value.snapback;
    if (Number.isSafeInteger(value.layerCount) && finite(value.layerCount)) actual.layerCount = value.layerCount;
    if (value.adapter !== undefined) {
        const adapter = parseAdapter(value.adapter);
        if (!adapter) return null;
        actual.adapter = adapter;
    }
    return actual;
}

export function validSamplingSteps(steps?: number) {
    return steps === undefined || (Number.isInteger(steps) && steps >= 1 && steps <= 100);
}

export function isSeed(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function readStringList(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function parseAdapter(value: unknown): LocalImageAdapterSelection | null {
    if (!isRecord(value) || typeof value.id !== 'string' || !value.id.trim() || !finite(value.strength)
        || (value.revision !== undefined && typeof value.revision !== 'string')) return null;
    return { id: value.id, strength: value.strength, ...(value.revision !== undefined ? { revision: value.revision } : {}) };
}

function finite(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
