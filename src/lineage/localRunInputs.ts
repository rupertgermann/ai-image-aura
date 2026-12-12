export interface EditorLocalRunInputs {
    target: string;
    targetDimensions?: { width: number; height: number };
    compositionContext?: string;
    references: string[];
}

export type LocalRunInputAsset =
    | { mimeType: string; dataUrl: string }
    | { mimeType: string; fileName: string };

export type LocalRunInputAssets =
    | { kind: 'generation'; references: LocalRunInputAsset[] }
    | {
        kind: 'edit';
        target: LocalRunInputAsset;
        targetDimensions?: EditorLocalRunInputs['targetDimensions'];
        compositionContext?: LocalRunInputAsset;
        references: LocalRunInputAsset[];
    };

export function buildLocalRunInputAssets(input: readonly string[] | EditorLocalRunInputs): LocalRunInputAssets {
    if ('target' in input) {
        return {
            kind: 'edit',
            target: createAsset(input.target),
            ...(input.targetDimensions ? { targetDimensions: input.targetDimensions } : {}),
            ...(input.compositionContext ? { compositionContext: createAsset(input.compositionContext) } : {}),
            references: input.references.map(createAsset),
        };
    }

    return { kind: 'generation', references: input.map(createAsset) };
}

export function parseLocalRunInputAssets(value: unknown): LocalRunInputAssets | null {
    if (!isRecord(value) || !Array.isArray(value.references)) return null;

    const references = value.references.map(parseAsset);
    if (references.some((reference) => reference === null)) return null;
    const validReferences = references.filter((reference) => reference !== null);
    if (value.kind === 'generation') return { kind: 'generation', references: validReferences };
    if (value.kind !== 'edit') return null;

    const target = parseAsset(value.target);
    const compositionContext = parseAsset(value.compositionContext);
    const targetDimensions = parseDimensions(value.targetDimensions);
    if (!target || (!compositionContext && value.compositionContext !== undefined)
        || (!targetDimensions && value.targetDimensions !== undefined)) return null;

    return {
        kind: 'edit',
        target,
        ...(targetDimensions ? { targetDimensions } : {}),
        ...(compositionContext ? { compositionContext } : {}),
        references: validReferences,
    };
}

export function readExactReferenceDataUrls(assets: LocalRunInputAssets): string[] | null {
    const dataUrls: string[] = [];
    for (const reference of assets.references) {
        if (!('dataUrl' in reference)) return null;
        dataUrls.push(reference.dataUrl);
    }
    return dataUrls;
}

export function readEditorLocalRunInputs(value: unknown): EditorLocalRunInputs | null {
    const assets = parseLocalRunInputAssets(value);
    if (assets?.kind !== 'edit' || !('dataUrl' in assets.target)) return null;
    if (assets.compositionContext && !('dataUrl' in assets.compositionContext)) return null;

    const references = readExactReferenceDataUrls(assets);
    return references && {
        target: assets.target.dataUrl,
        ...(assets.targetDimensions ? { targetDimensions: assets.targetDimensions } : {}),
        ...(assets.compositionContext ? { compositionContext: assets.compositionContext.dataUrl } : {}),
        references,
    };
}

export function parseDraftLocalRunInputs(value: unknown): EditorLocalRunInputs | undefined {
    const isDataUrl = (url: unknown): url is string => typeof url === 'string' && !!getDataUrlMimeType(url);
    if (!isRecord(value) || !isDataUrl(value.target)
        || !Array.isArray(value.references) || !value.references.every(isDataUrl)) return undefined;
    const targetDimensions = parseDimensions(value.targetDimensions);
    if ((!targetDimensions && value.targetDimensions !== undefined)
        || (value.compositionContext !== undefined && !isDataUrl(value.compositionContext))) return undefined;
    return { target: value.target, targetDimensions, compositionContext: value.compositionContext, references: value.references };
}

function createAsset(dataUrl: string): LocalRunInputAsset {
    const mimeType = getDataUrlMimeType(dataUrl);
    if (!mimeType) throw new Error('A saved local image input has an invalid data URL.');
    return { dataUrl, mimeType };
}

function parseAsset(value: unknown): LocalRunInputAsset | null {
    if (!isRecord(value) || typeof value.mimeType !== 'string' || !value.mimeType) return null;
    if (typeof value.dataUrl === 'string' && getDataUrlMimeType(value.dataUrl) === value.mimeType) {
        return { mimeType: value.mimeType, dataUrl: value.dataUrl };
    }
    if (typeof value.fileName === 'string' && value.fileName && value.dataUrl === undefined) {
        return { mimeType: value.mimeType, fileName: value.fileName };
    }
    return null;
}

function getDataUrlMimeType(dataUrl: string): string | undefined {
    return /^data:([^;,]+);base64,./.exec(dataUrl)?.[1];
}

function parseDimensions(value: unknown): EditorLocalRunInputs['targetDimensions'] {
    if (!isRecord(value) || !isPositiveInteger(value.width) || !isPositiveInteger(value.height)) return undefined;
    return { width: value.width, height: value.height };
}

function isPositiveInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}
