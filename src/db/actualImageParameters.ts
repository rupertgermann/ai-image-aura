import { parseLocalImageRun, type LocalImageRun } from '../local-images/LocalImageRun';
import type { ActualImageParameters } from './types';

export function parseActualImageParameters(value: unknown): ActualImageParameters | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;

    const record = value as Record<string, unknown>;
    const localRun = parseLocalImageRun(record.localRun);
    const localEdit = parseLocalImageRun(record.localEdit);
    const parameters: ActualImageParameters = {
        ...(typeof record.revisedPrompt === 'string' ? { revisedPrompt: record.revisedPrompt } : {}),
        ...(typeof record.size === 'string' ? { size: record.size } : {}),
        ...(typeof record.quality === 'string' ? { quality: record.quality } : {}),
        ...(typeof record.elapsedMs === 'number' && Number.isFinite(record.elapsedMs) ? { elapsedMs: record.elapsedMs } : {}),
        ...(localRun ? { localRun } : {}),
        ...(localEdit ? { localEdit } : {}),
    };

    return Object.keys(parameters).length ? parameters : undefined;
}

export function withLocalImageRun(actualParameters?: ActualImageParameters, localRun?: LocalImageRun) {
    return localRun ? { ...actualParameters, localRun } : actualParameters;
}
