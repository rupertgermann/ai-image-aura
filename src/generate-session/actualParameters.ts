import type { ActualImageParameters, ArchiveImage } from '../db/types';
import { getActiveGenerateArchiveFields, type GenerateRunDraft } from './GenerateSession';
import { isNewLocalImageModelSlug } from '../utils/openaiModels';

export interface RequestedImageParameters {
    size?: string;
    quality?: string;
}

export interface ActualParameterRow {
    label: string;
    requested?: string;
    actual: string;
    changed: boolean;
}

export interface ActualParameterDetails {
    rows: ActualParameterRow[];
    revisedPrompt?: string;
    elapsedLabel?: string;
}

export function getRequestedGenerateParameters(draft: GenerateRunDraft): RequestedImageParameters {
    const fields = getActiveGenerateArchiveFields(draft);
    const localSize = isNewLocalImageModelSlug(draft.model)
        ? formatDimensions(draft.localOptions?.width ?? fields.width, draft.localOptions?.height ?? fields.height)
        : undefined;

    return {
        size: localSize ?? fields.aspectRatio,
        quality: fields.quality,
    };
}

export function getRequestedArchiveParameters(image: ArchiveImage): RequestedImageParameters {
    const localOptions = image.actualParameters?.localRun?.options;
    return {
        size: formatDimensions(localOptions?.width, localOptions?.height) ?? image.aspectRatio,
        quality: image.quality,
    };
}

export function getActualImageSize(parameters?: ActualImageParameters) {
    const actual = parameters?.localRun?.actual;
    return formatDimensions(actual?.width, actual?.height) ?? parameters?.size;
}

export function buildActualParameterDetails(input: {
    actualParameters?: ActualImageParameters;
    requestedParameters?: RequestedImageParameters;
}): ActualParameterDetails {
    const actualParameters = input.actualParameters;
    if (!actualParameters) {
        return { rows: [] };
    }

    const rows: ActualParameterRow[] = [];
    const localRun = actualParameters.localRun;
    const actualSize = getActualImageSize(actualParameters);
    if (actualSize) {
        rows.push(buildRow('Size', input.requestedParameters?.size, actualSize));
    }
    if (actualParameters.quality) {
        rows.push(buildRow('Quality', input.requestedParameters?.quality, actualParameters.quality));
    }
    if (localRun) {
        for (const [label, requested, actual] of [
            ['Seed', localRun.options.seed, localRun.seed],
            ['Steps', localRun.options.steps, localRun.actual.steps],
            ['Guidance scale', localRun.options.guidanceScale, localRun.actual.guidanceScale],
            ['Sampler', undefined, localRun.actual.sampler],
            ['Scheduler', undefined, localRun.actual.scheduler],
            ['Runtime', undefined, localRun.runtime],
        ] as const) {
            if (actual !== undefined) rows.push(buildRow(label, requested?.toString(), actual.toString()));
        }
        if (typeof localRun.actual.snapback === 'boolean') {
            rows.push(buildRow('Snapback', toggleLabel(localRun.options.snapback), toggleLabel(localRun.actual.snapback) ?? 'Off'));
        }
    }

    return {
        rows,
        ...(actualParameters.revisedPrompt && actualParameters.revisedPrompt !== localRun?.effectiveCaption ? { revisedPrompt: actualParameters.revisedPrompt } : {}),
        ...(typeof actualParameters.elapsedMs === 'number' && Number.isFinite(actualParameters.elapsedMs)
            ? { elapsedLabel: formatElapsedMs(actualParameters.elapsedMs) }
            : {}),
    };
}

function formatDimensions(width?: number, height?: number) {
    return width && height ? `${width}x${height}` : undefined;
}

function toggleLabel(on?: boolean) {
    return on === undefined ? undefined : on ? 'On' : 'Off';
}

export function hasActualParameterDetails(details: ActualParameterDetails) {
    return details.rows.length > 0 || Boolean(details.revisedPrompt) || Boolean(details.elapsedLabel);
}

function buildRow(label: string, requested: string | undefined, actual: string): ActualParameterRow {
    return {
        label,
        requested,
        actual,
        changed: Boolean(requested && requested !== actual),
    };
}

function formatElapsedMs(elapsedMs: number) {
    if (elapsedMs < 1000) {
        return `${Math.round(elapsedMs)} ms`;
    }

    return `${(elapsedMs / 1000).toFixed(1)} s`;
}
