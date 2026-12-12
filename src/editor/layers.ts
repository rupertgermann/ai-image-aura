import {
    isLayerBlendMode,
    isRasterLayer,
    type ApiCostLedger,
    type ArchiveImage,
    type ArchiveLayer,
    type ArchiveLayerCommon,
    type ArchiveLayerStack,
    type ArchiveShapeLayer,
    type ArchiveSvgLayer,
    type ArchiveTextLayer,
    type ImageAdjustments,
} from '../db/types';
import type { EditorLineageTransformMaskAsset } from '../lineage/editorLineageMetadata';
import type { StoredImageModelSlug } from '../utils/openaiModels';
import type { LocalImageRun } from '../local-images/LocalImageRun';
import type { EditorLocalRunInputs } from '../lineage/localRunInputs';
import { measureTextLayer, validateLayerContentSize } from './layerContent';

export const DEFAULT_HISTORY_LIMIT = 50;

export type EditorAdjustments = ImageAdjustments;

export const DEFAULT_ADJUSTMENTS: EditorAdjustments = {
    brightness: 100,
    contrast: 100,
    saturation: 100,
    filter: 'none',
};

export function hasAdjustments(adjustments: EditorAdjustments | undefined): boolean {
    return !!adjustments && (adjustments.brightness !== DEFAULT_ADJUSTMENTS.brightness
        || adjustments.contrast !== DEFAULT_ADJUSTMENTS.contrast
        || adjustments.saturation !== DEFAULT_ADJUSTMENTS.saturation
        || adjustments.filter !== DEFAULT_ADJUSTMENTS.filter);
}

export interface DraftAiTransform extends AiTransformTargetMetadata {
    aiEditPrompt: string;
    aiEditModel: StoredImageModelSlug;
    resultLayerIds: string[];
    costLedger?: ApiCostLedger;
    transformMask?: EditorLineageTransformMaskAsset | null;
    localRun?: LocalImageRun;
    localRunInputs?: EditorLocalRunInputs;
}

export interface EditorDraft {
    layerStack: ArchiveLayerStack;
    adjustments: EditorAdjustments;
    references: string[];
    selectedLayerIds: string[];
    primarySelectedLayerId: string | null;
    // Pending transforms in request order. Saved layers already contribute through the source image.
    pendingAiTransforms?: DraftAiTransform[];
}

export interface LayerHistoryState {
    past: EditorDraft[];
    present: EditorDraft;
    future: EditorDraft[];
}

export function createBaseLayerStack(image: ArchiveImage): ArchiveLayerStack {
    const { width: canvasWidth, height: canvasHeight } = resolveImageDimensions(image);

    return {
        canvasWidth,
        canvasHeight,
        layers: [
            {
                id: 'base',
                name: 'Base',
                kind: 'base',
                assetUrl: image.url,
                x: 0,
                y: 0,
                width: canvasWidth,
                height: canvasHeight,
                rotation: 0,
                opacity: 1,
                blendMode: 'normal',
                visible: true,
                locked: true,
            },
        ],
    };
}

export function hydrateLayerStack(image: ArchiveImage): ArchiveLayerStack {
    if (image.layerStack?.layers.length) {
        return repairLayerStackDimensions(normalizeLayerStack(image.layerStack), image);
    }

    return createBaseLayerStack(image);
}

export function normalizeLayerStack(layerStack: ArchiveLayerStack): ArchiveLayerStack {
    return {
        canvasWidth: layerStack.canvasWidth,
        canvasHeight: layerStack.canvasHeight,
        adjustments: layerStack.adjustments,
        layers: layerStack.layers.map((layer, index) => ({
            ...layer,
            name: layer.name || (index === 0 ? 'Base' : `Layer ${index + 1}`),
            rotation: layer.rotation ?? 0,
            opacity: clampOpacity(layer.opacity ?? 1),
            blendMode: isLayerBlendMode(layer.blendMode) ? layer.blendMode : 'normal',
            visible: layer.visible ?? true,
            locked: layer.kind === 'base' ? true : !!layer.locked,
        })),
    };
}

export function createEditorDraft(image: ArchiveImage): EditorDraft {
    const layerStack = hydrateLayerStack(image);

    return {
        layerStack,
        adjustments: layerStack.adjustments ?? DEFAULT_ADJUSTMENTS,
        references: image.references ?? [],
        selectedLayerIds: ['base'],
        primarySelectedLayerId: 'base',
    };
}

export function repairEditorDraftForImage(draft: EditorDraft, image: ArchiveImage): EditorDraft {
    // Another tab may have saved a transform while this draft kept newer adjustments.
    const savedResults = new Set(image.layerStack?.layers.filter(layer => layer.kind === 'ai-result').map(layer => layer.id));
    return {
        ...draft,
        layerStack: repairLayerStackDimensions(normalizeLayerStack(draft.layerStack), image),
        pendingAiTransforms: draft.pendingAiTransforms?.filter(edit => !edit.resultLayerIds.some(id => savedResults.has(id))),
    };
}

export function hasDurableLayerStack(layerStack: ArchiveLayerStack): boolean {
    return layerStack.layers.some((layer) => layer.kind !== 'base' || hasAdjustments(layer.adjustments));
}

export function addUploadedLayer(
    layerStack: ArchiveLayerStack,
    assetUrl: string,
    makeId: () => string,
    name = 'Uploaded layer',
    sourceSize?: { width: number; height: number },
): { layerStack: ArchiveLayerStack; layerId: string } {
    return appendLayer(layerStack, {
        ...centeredLayer(layerStack, makeId(), name, fitLayerToCanvas(layerStack.canvasWidth, layerStack.canvasHeight, sourceSize)),
        kind: 'uploaded',
        assetUrl,
    });
}

export const DEFAULT_SHAPE_FILL = '#f4b740';

export function addTextLayer(layerStack: ArchiveLayerStack, makeId: () => string) {
    const text = { text: 'Text', font: 'sans-serif', fontSize: 32, color: '#202020' } satisfies TextLayerProperties;
    return appendLayer(layerStack, {
        ...centeredLayer(layerStack, makeId(), 'Text', validateLayerContentSize(measureTextLayer(text))),
        kind: 'text',
        ...text,
    });
}

export function addShapeLayer(layerStack: ArchiveLayerStack, makeId: () => string, shape: ArchiveShapeLayer['shape']) {
    const size = {
        width: Math.max(1, Math.min(240, layerStack.canvasWidth * 0.6)),
        height: Math.max(1, Math.min(160, layerStack.canvasHeight * 0.6)),
    };
    return appendLayer(layerStack, {
        ...centeredLayer(layerStack, makeId(), shape === 'rectangle' ? 'Rectangle' : 'Ellipse', size),
        kind: 'shape',
        shape,
        fill: DEFAULT_SHAPE_FILL,
        stroke: '#202020',
        strokeWidth: 2,
    });
}

export function createSvgLayer(layerStack: ArchiveLayerStack, { id, name, svgSource, size }: {
    id: string;
    name: string;
    svgSource: string;
    size: Pick<LayerBounds, 'width' | 'height'>;
}): ArchiveSvgLayer {
    return {
        ...centeredLayer(layerStack, id, name, fitLayerToCanvas(layerStack.canvasWidth, layerStack.canvasHeight, size)),
        kind: 'svg',
        svgSource,
    };
}

function centeredLayer(layerStack: ArchiveLayerStack, id: string, name: string, { width, height }: Pick<LayerBounds, 'width' | 'height'>): ArchiveLayerCommon {
    return {
        id,
        name,
        x: (layerStack.canvasWidth - width) / 2,
        y: (layerStack.canvasHeight - height) / 2,
        width,
        height,
        rotation: 0,
        opacity: 1,
        blendMode: 'normal',
        visible: true,
        locked: false,
    };
}

export function appendLayer(layerStack: ArchiveLayerStack, layer: ArchiveLayer): { layerStack: ArchiveLayerStack; layerId: string } {
    return {
        layerStack: {
            ...layerStack,
            layers: [...layerStack.layers, layer],
        },
        layerId: layer.id,
    };
}

export function insertAiResultLayer(
    layerStack: ArchiveLayerStack,
    targetLayerIds: string[],
    assetUrl: string,
    makeId: () => string,
    bounds: LayerBounds,
    mode: 'replace' | 'overlay',
): { layerStack: ArchiveLayerStack; layerId: string } {
    const layer = createAiResultLayer(makeId(), 'AI result', assetUrl, bounds);
    return {
        layerStack: insertTransformLayers(layerStack, targetLayerIds, [layer], mode),
        layerId: layer.id,
    };
}

export function insertDecomposedLayers(
    layerStack: ArchiveLayerStack,
    targetLayerIds: string[],
    assetUrls: string[],
    makeId: () => string,
    bounds: LayerBounds,
) {
    const layers = assetUrls.map((url, index) => createAiResultLayer(makeId(), `Decomposed layer ${index + 1}`, url, bounds));
    return { layerStack: insertTransformLayers(layerStack, targetLayerIds, layers, 'replace-all'), layers };
}

function insertTransformLayers(
    layerStack: ArchiveLayerStack,
    targetLayerIds: string[],
    insertedLayers: ArchiveLayer[],
    mode: 'replace' | 'replace-all' | 'overlay',
): ArchiveLayerStack {
    const targetIndexes = targetLayerIds
        .map((id) => layerStack.layers.findIndex((layer) => layer.id === id))
        .filter((index) => index >= 0);
    const insertIndex = targetIndexes.length ? Math.max(...targetIndexes) + 1 : layerStack.layers.length;
    const layers = layerStack.layers.map((layer) => {
        if (mode === 'overlay' || !targetLayerIds.includes(layer.id) || (mode === 'replace' && layer.kind === 'base')) {
            return layer;
        }
        return { ...layer, visible: false };
    });

    return {
        ...layerStack,
        layers: [...layers.slice(0, insertIndex), ...insertedLayers, ...layers.slice(insertIndex)],
    };
}

function createAiResultLayer(id: string, name: string, assetUrl: string, bounds: LayerBounds): ArchiveLayer {
    return {
        id,
        name,
        kind: 'ai-result',
        assetUrl,
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        rotation: 0,
        opacity: 1,
        blendMode: 'normal',
        visible: true,
        locked: false,
    };
}

export function moveLayer(layerStack: ArchiveLayerStack, layerId: string, direction: -1 | 1): ArchiveLayerStack {
    const index = layerStack.layers.findIndex((layer) => layer.id === layerId);
    if (index <= 0) {
        return layerStack;
    }

    const layer = layerStack.layers[index];
    if (!layer || layer.locked) {
        return layerStack;
    }

    const nextIndex = index + direction;
    if (nextIndex <= 0 || nextIndex >= layerStack.layers.length) {
        return layerStack;
    }

    const layers = [...layerStack.layers];
    const [removed] = layers.splice(index, 1);
    layers.splice(nextIndex, 0, removed);
    return { ...layerStack, layers };
}

export function getEditableLayerIds(layerStack: ArchiveLayerStack, layerIds: string[]): string[] {
    const selected = new Set(layerIds);
    return layerStack.layers
        .filter((layer) => selected.has(layer.id) && layer.kind !== 'base' && !layer.locked)
        .map((layer) => layer.id);
}

export type TextLayerProperties = Pick<ArchiveTextLayer, 'text' | 'font' | 'fontSize' | 'color'>;
export type ShapeLayerProperties = Pick<ArchiveShapeLayer, 'width' | 'height' | 'fill' | 'stroke' | 'strokeWidth'>;
export type LayerTransform = Pick<ArchiveLayerCommon, 'x' | 'y' | 'width' | 'height' | 'rotation'>;

export function updateLayer(layerStack: ArchiveLayerStack, layerId: string, patch: Partial<Omit<ArchiveLayerCommon, 'id'>>): ArchiveLayerStack {
    return replaceLayer(layerStack, layerId, (layer) => ({
        ...layer,
        ...(!layer.locked ? patch : {}),
        name: patch.name ?? layer.name,
        visible: patch.visible ?? layer.visible,
        opacity: layer.locked || patch.opacity === undefined ? layer.opacity : clampOpacity(patch.opacity),
        locked: layer.kind === 'base' || (patch.locked ?? layer.locked),
    }));
}

export function updateTextLayer(layerStack: ArchiveLayerStack, layerId: string, patch: Partial<TextLayerProperties>): ArchiveLayerStack {
    return replaceLayer(layerStack, layerId, (layer) => {
        if (layer.kind !== 'text' || layer.locked) return layer;
        const next = { ...layer, ...patch };
        if (next.text !== layer.text || next.font !== layer.font || next.fontSize !== layer.fontSize) {
            return { ...next, ...validateLayerContentSize(measureTextLayer(next)) };
        }
        return next.color !== layer.color ? next : layer;
    });
}

export function updateShapeLayer(layerStack: ArchiveLayerStack, layerId: string, patch: Partial<ShapeLayerProperties>): ArchiveLayerStack {
    return replaceLayer(layerStack, layerId, (layer) => {
        if (layer.kind !== 'shape' || layer.locked) return layer;
        const next = { ...layer, ...patch };
        validateLayerContentSize(next);
        return next;
    });
}

export function transformLayer(layerStack: ArchiveLayerStack, layerId: string, transform: LayerTransform): ArchiveLayerStack {
    return replaceLayer(layerStack, layerId, (layer) => {
        if (layer.kind === 'base' || layer.locked) return layer;
        if (layer.kind !== 'text' || (layer.width === transform.width && layer.height === transform.height)) {
            if (!isRasterLayer(layer)) validateLayerContentSize(transform);
            return { ...layer, ...transform };
        }
        const scale = Math.min(transform.width / layer.width, transform.height / layer.height);
        const fontSize = Math.max(1, layer.fontSize * scale);
        const { width, height } = validateLayerContentSize(measureTextLayer({ ...layer, fontSize }));
        // Keep the handle's center when the measured bounds round to a different size.
        return {
            ...layer,
            ...transform,
            fontSize,
            width,
            height,
            x: transform.x + (transform.width - width) / 2,
            y: transform.y + (transform.height - height) / 2,
        };
    });
}

function replaceLayer(layerStack: ArchiveLayerStack, layerId: string, update: (layer: ArchiveLayer) => ArchiveLayer): ArchiveLayerStack {
    const index = layerStack.layers.findIndex((layer) => layer.id === layerId);
    if (index < 0) return layerStack;
    const previous = layerStack.layers[index];
    const layer = update(previous);
    if (layer === previous) return layerStack;
    const layers = [...layerStack.layers];
    layers[index] = layer;
    return { ...layerStack, layers };
}

export function reorderLayer(layerStack: ArchiveLayerStack, layerId: string, targetIndex: number): ArchiveLayerStack {
    const index = layerStack.layers.findIndex((layer) => layer.id === layerId);
    const layer = layerStack.layers[index];
    if (index <= 0 || !layer || layer.locked) {
        return layerStack;
    }

    const clampedTarget = Math.min(Math.max(targetIndex, 1), layerStack.layers.length - 1);
    if (clampedTarget === index) {
        return layerStack;
    }

    const layers = [...layerStack.layers];
    const [removed] = layers.splice(index, 1);
    layers.splice(clampedTarget, 0, removed);
    return { ...layerStack, layers };
}

export function nudgeLayers(layerStack: ArchiveLayerStack, layerIds: string[], dx: number, dy: number): ArchiveLayerStack {
    const ids = new Set(layerIds);
    if (!ids.size || (dx === 0 && dy === 0)) {
        return layerStack;
    }

    let changed = false;
    const layers = layerStack.layers.map((layer) => {
        if (!ids.has(layer.id) || layer.locked || layer.kind === 'base') {
            return layer;
        }

        changed = true;
        return { ...layer, x: layer.x + dx, y: layer.y + dy };
    });

    return changed ? { ...layerStack, layers } : layerStack;
}

export function deleteLayers(layerStack: ArchiveLayerStack, layerIds: string[]): ArchiveLayerStack {
    const ids = new Set(layerIds);
    return {
        ...layerStack,
        layers: layerStack.layers.filter((layer) => layer.kind === 'base' || !ids.has(layer.id)),
    };
}

export function duplicateLayers(
    layerStack: ArchiveLayerStack,
    layerIds: string[],
    makeId: () => string,
) {
    const ids = new Set(layerIds);
    const copyIds = new Map<string, string>();
    const layers = layerStack.layers.flatMap((layer) => {
        if (layer.kind === 'base' || !ids.has(layer.id)) {
            return [layer];
        }

        const duplicatedLayer = {
            ...layer,
            id: makeId(),
            name: `${layer.name} copy`,
            x: layer.x + 24,
            y: layer.y + 24,
        };
        copyIds.set(layer.id, duplicatedLayer.id);
        return [layer, duplicatedLayer];
    });

    return { layerStack: { ...layerStack, layers }, duplicatedIds: [...copyIds.values()], copyIds };
}

export interface LayerBounds {
    x: number;
    y: number;
    width: number;
    height: number;
}

export type AiTransformTargetMode = 'whole-composition' | 'selected-layers';

export interface AiTransformTargetMetadata {
    targetMode: AiTransformTargetMode;
    targetLayerCount: number | null;
    targetIncludesBaseLayer: boolean | null;
}

export interface AiTransformTargetPlan {
    mode: AiTransformTargetMode;
    targetLayerIds: string[];
    targetBounds: LayerBounds;
    requiresCompositionContext: boolean;
    metadata: AiTransformTargetMetadata;
}

export function planAiTransformTarget(draft: EditorDraft): AiTransformTargetPlan {
    const selectedIds = new Set(draft.selectedLayerIds);
    const selectedVisibleLayers = draft.layerStack.layers.filter((layer) => selectedIds.has(layer.id) && layer.visible);
    const hasSelectedNonBaseLayer = selectedVisibleLayers.some((layer) => layer.kind !== 'base');

    if (hasSelectedNonBaseLayer) {
        const targetLayerIds = selectedVisibleLayers.map((layer) => layer.id);
        const targetBounds = getCombinedLayerBounds(draft.layerStack, targetLayerIds);

        if (targetBounds) {
            return {
                mode: 'selected-layers',
                targetLayerIds,
                targetBounds,
                requiresCompositionContext: true,
                metadata: {
                    targetMode: 'selected-layers',
                    targetLayerCount: targetLayerIds.length,
                    targetIncludesBaseLayer: selectedVisibleLayers.some((layer) => layer.kind === 'base'),
                },
            };
        }
    }

    const targetLayerIds = draft.layerStack.layers
        .filter((layer) => layer.visible)
        .map((layer) => layer.id);

    return {
        mode: 'whole-composition',
        targetLayerIds,
        targetBounds: getWholeCompositionBounds(draft.layerStack),
        requiresCompositionContext: false,
        metadata: {
            targetMode: 'whole-composition',
            targetLayerCount: null,
            targetIncludesBaseLayer: null,
        },
    };
}

export function getCombinedLayerBounds(layerStack: ArchiveLayerStack, layerIds: string[]): LayerBounds | null {
    const ids = new Set(layerIds);
    const targetLayers = layerStack.layers.filter((layer) => ids.has(layer.id) && layer.visible);
    if (!targetLayers.length) {
        return null;
    }

    const bounds = targetLayers.map((layer) => {
        const angle = (layer.rotation * Math.PI) / 180;
        const quarterTurn = layer.rotation % 90 === 0;
        const cos = Math.abs(quarterTurn ? Math.round(Math.cos(angle)) : Math.cos(angle));
        const sin = Math.abs(quarterTurn ? Math.round(Math.sin(angle)) : Math.sin(angle));
        const halfWidth = (layer.width * cos + layer.height * sin) / 2;
        const halfHeight = (layer.width * sin + layer.height * cos) / 2;
        const centerX = layer.x + layer.width / 2;
        const centerY = layer.y + layer.height / 2;
        return { left: centerX - halfWidth, top: centerY - halfHeight, right: centerX + halfWidth, bottom: centerY + halfHeight };
    });
    const minX = Math.floor(Math.min(...bounds.map((bound) => bound.left)));
    const minY = Math.floor(Math.min(...bounds.map((bound) => bound.top)));
    const maxX = Math.ceil(Math.max(...bounds.map((bound) => bound.right)));
    const maxY = Math.ceil(Math.max(...bounds.map((bound) => bound.bottom)));

    return {
        x: minX,
        y: minY,
        width: maxX - minX,
        height: maxY - minY,
    };
}

function getWholeCompositionBounds(layerStack: ArchiveLayerStack): LayerBounds {
    return {
        x: 0,
        y: 0,
        width: layerStack.canvasWidth,
        height: layerStack.canvasHeight,
    };
}

export function pushHistory(
    history: LayerHistoryState,
    nextDraft: EditorDraft,
    limit = DEFAULT_HISTORY_LIMIT,
): LayerHistoryState {
    const past = [...history.past, history.present].slice(-limit);
    return { past, present: nextDraft, future: [] };
}

export function undoHistory(history: LayerHistoryState): LayerHistoryState {
    const previous = history.past.at(-1);
    if (!previous) {
        return history;
    }

    return {
        past: history.past.slice(0, -1),
        present: previous,
        future: [history.present, ...history.future],
    };
}

export function redoHistory(history: LayerHistoryState): LayerHistoryState {
    const next = history.future[0];
    if (!next) {
        return history;
    }

    return {
        past: [...history.past, history.present],
        present: next,
        future: history.future.slice(1),
    };
}

function fitLayerToCanvas(canvasWidth: number, canvasHeight: number, sourceSize?: { width: number; height: number }) {
    const maxWidth = canvasWidth * 0.6;
    const maxHeight = canvasHeight * 0.6;
    const sourceWidth = sourceSize && sourceSize.width > 0 ? sourceSize.width : 1;
    const sourceHeight = sourceSize && sourceSize.height > 0 ? sourceSize.height : 1;
    const scale = Math.min(maxWidth / sourceWidth, maxHeight / sourceHeight);

    return {
        width: sourceWidth * scale,
        height: sourceHeight * scale,
    };
}

function clampOpacity(opacity: number) {
    return Math.min(1, Math.max(0, opacity));
}

function resolveImageDimensions(image: Pick<ArchiveImage, 'width' | 'height' | 'aspectRatio' | 'quality'>) {
    const explicitDimensions = getValidDimensions(image.width, image.height);
    const aspectDimensions = getAspectRatioDimensions(image.aspectRatio, image.quality);

    if (!explicitDimensions) {
        return aspectDimensions ?? { width: 1024, height: 1024 };
    }

    if (aspectDimensions && shouldRepairSquareFallback(explicitDimensions, aspectDimensions)) {
        return aspectDimensions;
    }

    return explicitDimensions;
}

function repairLayerStackDimensions(layerStack: ArchiveLayerStack, image: ArchiveImage): ArchiveLayerStack {
    const targetDimensions = resolveImageDimensions(image);
    if (layerStack.canvasWidth === targetDimensions.width && layerStack.canvasHeight === targetDimensions.height) {
        return layerStack;
    }

    if (!shouldRepairSquareFallback({
        width: layerStack.canvasWidth,
        height: layerStack.canvasHeight,
    }, targetDimensions)) {
        return layerStack;
    }

    const scaleX = targetDimensions.width / layerStack.canvasWidth;
    const scaleY = targetDimensions.height / layerStack.canvasHeight;

    return {
        ...layerStack,
        canvasWidth: targetDimensions.width,
        canvasHeight: targetDimensions.height,
        layers: layerStack.layers.map((layer) => ({
            ...layer,
            x: layer.kind === 'base' ? 0 : layer.x * scaleX,
            y: layer.kind === 'base' ? 0 : layer.y * scaleY,
            width: layer.width * scaleX,
            height: layer.height * scaleY,
        })),
    };
}

function getValidDimensions(width: number | undefined, height: number | undefined) {
    if (!width || !height || width <= 0 || height <= 0) {
        return null;
    }

    return { width, height };
}

function getAspectRatioDimensions(aspectRatio: string, quality: string) {
    const exactDimensions = parseExactDimensions(aspectRatio);
    if (exactDimensions) {
        return exactDimensions;
    }

    const ratioDimensions = parseRatioDimensions(aspectRatio, getLongEdgeFromQuality(quality));
    return ratioDimensions;
}

function parseExactDimensions(aspectRatio: string) {
    const match = aspectRatio.match(/^(\d+)x(\d+)$/);
    if (!match) {
        return null;
    }

    const width = Number(match[1]);
    const height = Number(match[2]);
    return getValidDimensions(width, height);
}

function parseRatioDimensions(aspectRatio: string, longEdge: number) {
    const match = aspectRatio.match(/^(\d+):(\d+)$/);
    if (!match) {
        return null;
    }

    const widthRatio = Number(match[1]);
    const heightRatio = Number(match[2]);
    if (!widthRatio || !heightRatio) {
        return null;
    }

    if (widthRatio >= heightRatio) {
        return {
            width: longEdge,
            height: Math.max(1, Math.round(longEdge * (heightRatio / widthRatio))),
        };
    }

    return {
        width: Math.max(1, Math.round(longEdge * (widthRatio / heightRatio))),
        height: longEdge,
    };
}

function getLongEdgeFromQuality(quality: string) {
    if (quality === '4K') {
        return 4096;
    }

    if (quality === '2K') {
        return 2048;
    }

    return 1024;
}

function shouldRepairSquareFallback(
    explicitDimensions: { width: number; height: number },
    aspectDimensions: { width: number; height: number } | null,
) {
    if (!aspectDimensions || aspectDimensions.width === aspectDimensions.height) {
        return false;
    }

    return explicitDimensions.width === 1024 && explicitDimensions.height === 1024;
}
