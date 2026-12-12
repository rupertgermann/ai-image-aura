import type { LocalImageRun } from '../local-images/LocalImageRun';

export interface ActualImageParameters {
    revisedPrompt?: string;
    size?: string;
    quality?: string;
    elapsedMs?: number;
    localRun?: LocalImageRun;
    localEdit?: LocalImageRun;
}

export type ApiCostKind = 'image-generation' | 'image-edit' | 'reasoning';

export type ApiCostStatus = 'calculated' | 'unavailable';

export interface ApiCostPricingSnapshot {
    source: string;
    snapshotDate: string;
    unit: 'per_1m_tokens';
    ratesUsdPer1M: Record<string, number>;
    notes?: string[];
}

export interface ApiCostLineItem {
    id: string;
    kind: ApiCostKind;
    operation: string;
    provider: string;
    model: string;
    label: string;
    status: ApiCostStatus;
    currency: 'USD';
    amountUsd?: number;
    usage?: Record<string, number>;
    pricing?: ApiCostPricingSnapshot;
    note?: string;
}

export interface ApiCostLedger {
    version: 1;
    currency: 'USD';
    items: ApiCostLineItem[];
}

export interface ArchiveImage {
    id: string;
    url: string;
    prompt: string;
    quality: string;
    aspectRatio: string;
    background: string;
    timestamp: string;
    model?: string;
    width?: number;
    height?: number;
    favorite?: boolean;
    references?: string[];
    style?: string;
    lighting?: string;
    palette?: string;
    actualParameters?: ActualImageParameters;
    costLedger?: ApiCostLedger;
    layerStack?: ArchiveLayerStack;
}

export type ArchiveImageSummary = Pick<ArchiveImage, 'id' | 'prompt' | 'timestamp' | 'quality' | 'favorite' | 'costLedger'>;

export type ArchiveRasterLayerKind = 'base' | 'uploaded' | 'ai-result';

export const ARCHIVE_LAYER_FONTS = ['sans-serif', 'serif', 'monospace'] as const;
export type ArchiveLayerFont = typeof ARCHIVE_LAYER_FONTS[number];

export type ArchiveLayerBlendMode =
    | 'normal'
    | 'multiply'
    | 'screen'
    | 'overlay'
    | 'darken'
    | 'lighten'
    | 'soft-light'
    | 'difference';

export const ARCHIVE_LAYER_BLEND_MODES: ArchiveLayerBlendMode[] = [
    'normal',
    'multiply',
    'screen',
    'overlay',
    'darken',
    'lighten',
    'soft-light',
    'difference',
];

export function isLayerBlendMode(value: unknown): value is ArchiveLayerBlendMode {
    return ARCHIVE_LAYER_BLEND_MODES.includes(value as ArchiveLayerBlendMode);
}

export interface ArchiveLayerCommon {
    id: string;
    name: string;
    x: number;
    y: number;
    width: number;
    height: number;
    rotation: number;
    opacity: number;
    blendMode: ArchiveLayerBlendMode;
    visible: boolean;
    locked: boolean;
    adjustments?: ImageAdjustments;
}

export interface ArchiveRasterLayer extends ArchiveLayerCommon {
    kind: ArchiveRasterLayerKind;
    assetUrl: string;
}

export interface ArchiveTextLayer extends ArchiveLayerCommon {
    kind: 'text';
    text: string;
    font: ArchiveLayerFont;
    fontSize: number;
    color: string;
}

export interface ArchiveShapeLayer extends ArchiveLayerCommon {
    kind: 'shape';
    shape: 'rectangle' | 'ellipse';
    fill: string | null;
    stroke: string;
    strokeWidth: number;
}

export interface ArchiveSvgLayer extends ArchiveLayerCommon {
    kind: 'svg';
    svgSource: string;
}

export type ArchiveLayer = ArchiveRasterLayer | ArchiveTextLayer | ArchiveShapeLayer | ArchiveSvgLayer;
export type ArchiveLayerKind = ArchiveLayer['kind'];

export function isRasterLayer(layer: ArchiveLayer): layer is ArchiveRasterLayer {
    return layer.kind === 'base' || layer.kind === 'uploaded' || layer.kind === 'ai-result';
}

export interface ArchiveLayerStack {
    canvasWidth: number;
    canvasHeight: number;
    layers: ArchiveLayer[];
    adjustments?: ImageAdjustments;
}

export interface ImageAdjustments {
    brightness: number;
    contrast: number;
    saturation: number;
    filter: string;
}
