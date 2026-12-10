import {
    ARCHIVE_LAYER_FONTS,
    isLayerBlendMode,
    type ArchiveLayerCommon,
    type ArchiveLayerStack,
    type ArchiveRasterLayer,
    type ArchiveShapeLayer,
    type ArchiveSvgLayer,
    type ArchiveTextLayer,
} from '../db/types';
import { validateLayerContentSize, validateTextLayerFontSize } from '../editor/layerContent';

type ArchiveRasterLayerMetadata = Omit<ArchiveRasterLayer, 'assetUrl'>;
type ArchiveSvgLayerMetadata = Omit<ArchiveSvgLayer, 'svgSource'>;
type LayerMetadata = ArchiveRasterLayerMetadata | ArchiveSvgLayerMetadata | ArchiveTextLayer | ArchiveShapeLayer;

export type ArchiveManifestLayer = ArchiveTextLayer | ArchiveShapeLayer
    | ((ArchiveRasterLayerMetadata | ArchiveSvgLayerMetadata) & { assetFileName: string });

export type ArchiveManifestLayerStack = Omit<ArchiveLayerStack, 'layers'> & { layers: ArchiveManifestLayer[] };

export function parseLayerStackMetadata<Layer>(
    value: unknown,
    withAsset: (metadata: LayerMetadata, entry: Record<string, unknown>) => Layer,
    allowLegacyRasterDefaults = false,
): Omit<ArchiveLayerStack, 'layers'> & { layers: Layer[] } {
    if (!isRecord(value) || !Array.isArray(value.layers)) {
        throw new Error('Invalid archive layer stack');
    }

    const layerIds = new Set<string>();
    return {
        canvasWidth: requireNumber(value.canvasWidth, 'layer stack canvasWidth'),
        canvasHeight: requireNumber(value.canvasHeight, 'layer stack canvasHeight'),
        adjustments: parseAdjustments(value.adjustments, 'composition'),
        layers: value.layers.map((entry, index) => {
            if (!isRecord(entry)) throw new Error('Invalid archive layer entry');
            const metadata = parseLayerMetadata(entry, index, allowLegacyRasterDefaults);
            if (layerIds.has(metadata.id)) throw new Error('Duplicate layer ID "' + metadata.id + '".');
            layerIds.add(metadata.id);
            return withAsset(metadata, entry);
        }),
    };
}

export function parseStoredLayerStack(value: unknown): ArchiveLayerStack {
    return parseLayerStackMetadata(value, (layer, entry) => {
        switch (layer.kind) {
            case 'base':
            case 'uploaded':
            case 'ai-result': {
                const { id, name, kind, ...properties } = layer;
                return { id, name, kind, assetUrl: requireString(entry.assetUrl ?? '', 'layer assetUrl'), ...properties };
            }
            case 'svg':
                return { ...layer, svgSource: requireString(entry.svgSource ?? '', 'layer svgSource') };
            default:
                return layer;
        }
    }, true);
}

function parseLayerMetadata(value: Record<string, unknown>, index: number, allowLegacyRasterDefaults: boolean): LayerMetadata {
    const { kind } = value;
    const raster = kind === 'base' || kind === 'uploaded' || kind === 'ai-result';
    if (!raster && kind !== 'text' && kind !== 'shape' && kind !== 'svg') throw new Error('Invalid layer kind');

    const legacy = allowLegacyRasterDefaults && raster;
    const adjustments = parseAdjustments(value.adjustments, 'layer');
    const common: ArchiveLayerCommon = {
        id: requireString(value.id, 'layer id'),
        name: requireString(legacy ? value.name ?? (index === 0 ? 'Base' : `Layer ${index + 1}`) : value.name, 'layer name'),
        x: requireNumber(value.x, 'layer x'),
        y: requireNumber(value.y, 'layer y'),
        width: requireNumber(value.width, 'layer width'),
        height: requireNumber(value.height, 'layer height'),
        rotation: requireNumber(legacy ? value.rotation ?? 0 : value.rotation, 'layer rotation'),
        opacity: requireNumber(legacy ? value.opacity ?? 1 : value.opacity, 'layer opacity'),
        blendMode: isLayerBlendMode(value.blendMode) ? value.blendMode : 'normal',
        visible: requireBoolean(legacy ? value.visible ?? true : value.visible, 'layer visible'),
        locked: requireBoolean(legacy ? value.locked ?? (kind === 'base') : value.locked, 'layer locked'),
        ...(adjustments && { adjustments }),
    };
    if (!raster) validateLayerContentSize(common);

    if (kind === 'text') {
        const font = ARCHIVE_LAYER_FONTS.find((option) => option === value.font);
        if (!font) throw new Error('Invalid layer font');
        const fontSize = requireNumber(value.fontSize, 'layer fontSize');
        validateTextLayerFontSize(fontSize);
        return {
            ...common, kind, font, fontSize,
            text: requireString(value.text, 'layer text'),
            color: requireHexColor(value.color, 'layer color'),
        };
    }

    if (kind === 'shape') {
        const { shape } = value;
        if (shape !== 'rectangle' && shape !== 'ellipse') throw new Error('Invalid layer shape');
        return {
            ...common, kind, shape,
            fill: value.fill === null ? null : requireHexColor(value.fill, 'layer fill'),
            stroke: requireHexColor(value.stroke, 'layer stroke'),
            strokeWidth: requireNumber(value.strokeWidth, 'layer strokeWidth', 0),
        };
    }

    return { ...common, kind };
}

export function parseAdjustments(value: unknown, target: 'composition' | 'layer'): ArchiveLayerStack['adjustments'] {
    if (value == null) return undefined;
    if (!isRecord(value)) throw new Error(`Invalid ${target} adjustments`);
    const { brightness, contrast, saturation, filter } = value;
    if (!isAdjustmentAmount(brightness) || !isAdjustmentAmount(contrast) || !isAdjustmentAmount(saturation)
        || typeof filter !== 'string'
        || !['none', 'grayscale(100%)', 'sepia(100%)', 'blur(5px)'].includes(filter)) {
        throw new Error(`Invalid ${target} adjustments`);
    }
    return { brightness, contrast, saturation, filter };
}

function isAdjustmentAmount(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 200;
}

function requireHexColor(value: unknown, label: string) {
    if (typeof value !== 'string' || !/^#[\da-f]{6}$/i.test(value)) {
        throw new Error(`Invalid ${label}`);
    }
    return value;
}

function requireNumber(value: unknown, label: string, minimum = -Infinity) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum) {
        throw new Error(`Invalid ${label}`);
    }
    return value;
}

function requireBoolean(value: unknown, label: string) {
    if (typeof value !== 'boolean') throw new Error(`Invalid ${label}`);
    return value;
}

export function requireString(value: unknown, label: string) {
    if (typeof value !== 'string') throw new Error(`Invalid ${label}`);
    return value;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
