import type { ActualImageParameters, ApiCostLedger, ArchiveLayerStack } from '../db/types';
import { parseLineageMetadata } from '../lineage/lineageMetadata';
import type { LineageStep } from '../lineage/types';
import { sanitizeApiCostLedger } from '../costs/apiCost';
import { parseActualImageParameters } from '../db/actualImageParameters';
import { isRecord, parseLayerStackMetadata, requireString, type ArchiveManifestLayer, type ArchiveManifestLayerStack } from './ArchiveLayerMetadata';

export type { ArchiveManifestLayer, ArchiveManifestLayerStack } from './ArchiveLayerMetadata';

export const ARCHIVE_MANIFEST_FILE = 'archive-manifest.json';
export const LINEAGE_MANIFEST_FILE = 'lineage-manifest.json';
export const RASTER_ARCHIVE_MANIFEST_VERSION = 1;
export const ARCHIVE_MANIFEST_VERSION = 2;
export const LINEAGE_MANIFEST_VERSION = 1;

type ArchiveManifestVersion = typeof RASTER_ARCHIVE_MANIFEST_VERSION | typeof ARCHIVE_MANIFEST_VERSION;

export interface ArchiveManifestReference {
    fileName: string;
}

export interface ArchiveManifestImage {
    id: string;
    prompt: string;
    quality: string;
    aspectRatio: string;
    background: string;
    timestamp: string;
    model?: string;
    width?: number;
    height?: number;
    favorite?: boolean;
    style?: string;
    lighting?: string;
    palette?: string;
    actualParameters?: ActualImageParameters;
    costLedger?: ApiCostLedger;
    imageFileName?: string;
    references: ArchiveManifestReference[];
    layerStack?: ArchiveManifestLayerStack;
}

export interface ArchiveManifest {
    version: ArchiveManifestVersion;
    images: ArchiveManifestImage[];
}

export interface LineageManifest {
    version: typeof LINEAGE_MANIFEST_VERSION;
    steps: LineageStep[];
}

export function createEmptyLineageManifest(): LineageManifest {
    return {
        version: LINEAGE_MANIFEST_VERSION,
        steps: [],
    };
}

export function parseArchiveManifest(value: unknown): ArchiveManifest {
    if (!isRecord(value) || !Array.isArray(value.images)) {
        throw new Error('Invalid archive manifest');
    }
    const { version } = value;
    if (version !== RASTER_ARCHIVE_MANIFEST_VERSION && version !== ARCHIVE_MANIFEST_VERSION) {
        throw new Error('Unsupported archive manifest version');
    }

    return {
        version,
        images: value.images.map((image) => parseArchiveManifestImage(image, version)),
    };
}

export function parseLineageManifest(value: unknown): LineageManifest {
    if (!isRecord(value) || !Array.isArray(value.steps)) {
        throw new Error('Invalid lineage manifest');
    }
    if (value.version !== LINEAGE_MANIFEST_VERSION) throw new Error('Unsupported lineage manifest version');

    return {
        version: LINEAGE_MANIFEST_VERSION,
        steps: value.steps.map(parseLineageStep),
    };
}

export function createLayerStackMetadata(layerStack: ArchiveManifestLayerStack): ArchiveLayerStack {
    return {
        ...layerStack,
        layers: layerStack.layers.map((layer) => {
            if (!('assetFileName' in layer)) return layer;
            const { assetFileName, ...metadata } = layer;
            void assetFileName;
            return metadata.kind === 'svg' ? { ...metadata, svgSource: '' } : { ...metadata, assetUrl: '' };
        }),
    };
}

function parseArchiveManifestImage(value: unknown, version: ArchiveManifestVersion): ArchiveManifestImage {
    if (!isRecord(value)) {
        throw new Error('Invalid archive image manifest entry');
    }

    return {
        id: requireString(value.id, 'archive image id'),
        prompt: requireString(value.prompt, 'archive image prompt'),
        quality: requireString(value.quality, 'archive image quality'),
        aspectRatio: requireString(value.aspectRatio, 'archive image aspectRatio'),
        background: requireString(value.background, 'archive image background'),
        timestamp: requireString(value.timestamp, 'archive image timestamp'),
        model: optionalString(value.model),
        width: optionalNumber(value.width),
        height: optionalNumber(value.height),
        favorite: optionalBoolean(value.favorite),
        style: optionalString(value.style),
        lighting: optionalString(value.lighting),
        palette: optionalString(value.palette),
        actualParameters: parseActualImageParameters(value.actualParameters),
        costLedger: sanitizeApiCostLedger(value.costLedger),
        imageFileName: optionalString(value.imageFileName),
        references: Array.isArray(value.references) ? value.references.map(parseArchiveManifestReference) : [],
        layerStack: value.layerStack == null ? undefined : parseArchiveManifestLayerStack(value.layerStack, version),
    };
}

function parseArchiveManifestReference(value: unknown): ArchiveManifestReference {
    if (!isRecord(value)) {
        throw new Error('Invalid archive reference manifest entry');
    }

    return {
        fileName: requireString(value.fileName, 'archive reference fileName'),
    };
}

function parseLineageStep(value: unknown): LineageStep {
    if (!isRecord(value)) {
        throw new Error('Invalid lineage step entry');
    }

    const metadata = value.metadata;
    if (!isRecord(metadata)) {
        throw new Error('Invalid lineage metadata');
    }

    const stepType = requireLineageStepType(value.stepType);

    return {
        id: requireString(value.id, 'lineage step id'),
        archiveImageId: requireString(value.archiveImageId, 'lineage archiveImageId'),
        parentStepId: value.parentStepId === null ? null : optionalString(value.parentStepId) ?? null,
        stepType,
        timestamp: requireString(value.timestamp, 'lineage timestamp'),
        metadata: parseLineageMetadata(stepType, metadata),
    };
}

function parseArchiveManifestLayerStack(value: unknown, version: ArchiveManifestVersion): ArchiveManifestLayerStack {
    return parseLayerStackMetadata<ArchiveManifestLayer>(value, (layer, entry) => {
        const { kind } = layer;
        if (version === RASTER_ARCHIVE_MANIFEST_VERSION && (kind === 'text' || kind === 'shape' || kind === 'svg')) {
            throw new Error(`Invalid layer kind '${kind}' in archive manifest version 1`);
        }
        if (kind === 'text' || kind === 'shape') return layer;

        const assetFileName = requireString(entry.assetFileName, 'layer assetFileName');
        if (kind === 'svg' && !assetFileName.toLowerCase().endsWith('.svg')) {
            throw new Error('Invalid SVG layer asset filename. Expected an .svg entry.');
        }
        return { ...layer, assetFileName };
    });
}

function requireLineageStepType(value: unknown): LineageStep['stepType'] {
    if (
        value === 'generation'
        || value === 'reference-generation'
        || value === 'ai-edit'
        || value === 'manual-edit'
        || value === 'overwrite'
        || value === 'save-as-copy'
        || value === 'autopilot-iteration'
    ) {
        return value;
    }

    throw new Error('Invalid lineage step type');
}

function optionalString(value: unknown) {
    return typeof value === 'string' ? value : undefined;
}

function optionalNumber(value: unknown) {
    return typeof value === 'number' ? value : undefined;
}

function optionalBoolean(value: unknown) {
    return typeof value === 'boolean' ? value : undefined;
}
