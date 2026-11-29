import type { ArchiveLayer, ArchiveLayerStack } from '../db/types';
import { applyPixelAdjustments } from './canvasFilterFallback';
import { hasAdjustments, type EditorAdjustments, type LayerBounds } from './layers';

const filteredLayers = new WeakMap<HTMLImageElement, { canvas: HTMLCanvasElement; adjustments: EditorAdjustments }>();

export async function renderLayerStackToDataUrl(
    layerStack: ArchiveLayerStack,
    adjustments: EditorAdjustments,
    bounds?: LayerBounds | null,
): Promise<string> {
    const canvas = document.createElement('canvas');
    const x = bounds?.x ?? 0;
    const y = bounds?.y ?? 0;
    const width = bounds?.width ?? layerStack.canvasWidth;
    const height = bounds?.height ?? layerStack.canvasHeight;
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));

    const context = canvas.getContext('2d');
    if (!context) {
        throw new Error('Canvas unavailable');
    }

    context.translate(-x, -y);

    for (const layer of layerStack.layers) {
        if (!layer.visible) {
            continue;
        }

        const image = await loadImage(layer.assetUrl);
        context.save();
        context.globalAlpha = layer.opacity;
        context.globalCompositeOperation = toCompositeOperation(layer.blendMode);
        const halfWidth = layer.width / 2;
        const halfHeight = layer.height / 2;
        const angle = layer.rotation * (Math.PI / 180);
        const cosine = Math.cos(angle);
        const sine = Math.sin(angle);
        // Match Konva's single transform so Canvas samples the same fractional edges.
        context.transform(cosine, sine, -sine, cosine,
            layer.x + halfWidth - (halfWidth * cosine - halfHeight * sine),
            layer.y + halfHeight - (halfWidth * sine + halfHeight * cosine));
        drawAdjustedLayerImage(context, image, layer);
        context.restore();
    }

    applyCompositionAdjustments(context, adjustments);
    return canvas.toDataURL('image/png');
}

export async function renderLayerStackToBlob(
    layerStack: ArchiveLayerStack,
    adjustments: EditorAdjustments,
    bounds?: LayerBounds | null,
): Promise<Blob> {
    const dataUrl = await renderLayerStackToDataUrl(layerStack, adjustments, bounds);
    const response = await fetch(dataUrl);
    return response.blob();
}

export function toCompositeOperation(blendMode: ArchiveLayer['blendMode'] | undefined): GlobalCompositeOperation {
    if (!blendMode || blendMode === 'normal') {
        return 'source-over';
    }

    return blendMode;
}

export function drawAdjustedLayerImage(
    context: CanvasRenderingContext2D,
    image: HTMLImageElement,
    { width, height, adjustments }: Pick<ArchiveLayer, 'width' | 'height' | 'adjustments'>,
) {
    if (typeof context.filter === 'string') {
        context.filter = buildCanvasFilter(adjustments);
    } else if (adjustments && hasAdjustments(adjustments)) {
        context.drawImage(filterLayerImage(image, width, height, adjustments), 0, 0, width, height);
        return;
    }
    if (adjustments?.filter === 'blur(5px)') {
        // The layer and its AI transform crop share the same bounds, including when blurred.
        const bounds = new Path2D();
        bounds.rect(0, 0, width, height);
        context.clip(bounds);
    }
    context.drawImage(image, 0, 0, width, height);
}

function filterLayerImage(image: HTMLImageElement, width: number, height: number, adjustments: EditorAdjustments) {
    const rasterWidth = Math.max(1, Math.round(width));
    const rasterHeight = Math.max(1, Math.round(height));
    const cached = filteredLayers.get(image);
    if (cached && cached.canvas.width === rasterWidth && cached.canvas.height === rasterHeight
        && cached.adjustments.brightness === adjustments.brightness
        && cached.adjustments.contrast === adjustments.contrast
        && cached.adjustments.saturation === adjustments.saturation
        && cached.adjustments.filter === adjustments.filter) return cached.canvas;

    const canvas = cached?.canvas ?? document.createElement('canvas');
    if (canvas.width !== rasterWidth) canvas.width = rasterWidth;
    if (canvas.height !== rasterHeight) canvas.height = rasterHeight;
    const drawing = canvas.getContext('2d', { willReadFrequently: true });
    if (!drawing) throw new Error('Canvas unavailable');
    drawing.clearRect(0, 0, rasterWidth, rasterHeight);
    drawing.drawImage(image, 0, 0, rasterWidth, rasterHeight);
    applyPixelAdjustments(drawing, adjustments);
    filteredLayers.set(image, { canvas, adjustments });
    return canvas;
}

export function applyCompositionAdjustments(context: CanvasRenderingContext2D, adjustments: EditorAdjustments) {
    if (!hasAdjustments(adjustments)) return;
    if (typeof context.filter !== 'string') {
        applyPixelAdjustments(context, adjustments);
        return;
    }

    context.save();
    context.resetTransform();
    // Replace the composited pixels so a filtered transparent pixel keeps its alpha.
    context.globalCompositeOperation = 'copy';
    context.filter = buildCanvasFilter(adjustments);
    context.drawImage(context.canvas, 0, 0);
    context.restore();
}

export function buildCanvasFilter(adjustments: EditorAdjustments | undefined, pixelScale = 1) {
    if (!adjustments || !hasAdjustments(adjustments)) return 'none';
    const { brightness, contrast, saturation, filter } = adjustments;
    const preset = filter === 'blur(5px)' ? ` blur(${5 * pixelScale}px)` : filter === 'none' ? '' : ` ${filter}`;
    return `brightness(${brightness}%) contrast(${contrast}%) saturate(${saturation}%)${preset}`;
}

function loadImage(source: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.crossOrigin = 'anonymous';
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('Failed to load layer image'));
        image.src = source;
    });
}
