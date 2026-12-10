import { isRasterLayer, type ArchiveLayer, type ArchiveShapeLayer, type ArchiveTextLayer } from '../db/types';
import { createSizedSvgLayerBlob } from './svgLayerSource';

export type LayerDrawable = HTMLImageElement | HTMLCanvasElement;
type TextStyle = Pick<ArchiveTextLayer, 'text' | 'font' | 'fontSize'>;

const maxDrawableEdge = 16_384;
const maxDrawablePixels = 16_777_216;
const recentContentLimit = 12;
// Keep at most one prepared version per recent layer, regardless of undo history.
const recentContent = new Map<string, { layer: ArchiveLayer; drawable: Promise<LayerDrawable> }>();

let measurementContext: CanvasRenderingContext2D | undefined;

export function measureTextLayer(layer: TextStyle) {
    measurementContext ??= createDrawingContext(1, 1);
    const { width, height } = layoutText(measurementContext, layer);
    return { width, height };
}

export function validateLayerContentSize(size: Pick<ArchiveLayer, 'width' | 'height'>) {
    const width = Math.max(1, Math.round(size.width));
    const height = Math.max(1, Math.round(size.height));
    if (!Number.isFinite(width) || !Number.isFinite(height) || size.width <= 0 || size.height <= 0
        || width > maxDrawableEdge || height > maxDrawableEdge || width * height > maxDrawablePixels) {
        throw new Error('Artwork exceeds the supported layer size.');
    }
    return { width, height };
}

export function hasSameLayerContent(previous: ArchiveLayer, current: ArchiveLayer): boolean {
    if (previous === current) return true;
    if (isRasterLayer(previous)) return isRasterLayer(current) && previous.assetUrl === current.assetUrl;
    if (previous.width !== current.width || previous.height !== current.height) return false;

    switch (previous.kind) {
        case 'text':
            return current.kind === 'text' && previous.text === current.text && previous.font === current.font
                && previous.fontSize === current.fontSize && previous.color === current.color;
        case 'shape':
            return current.kind === 'shape' && previous.shape === current.shape && previous.fill === current.fill
                && previous.stroke === current.stroke && previous.strokeWidth === current.strokeWidth;
        case 'svg':
            return current.kind === 'svg' && previous.svgSource === current.svgSource;
    }
}

export function prepareLayerContent(layer: ArchiveLayer): Promise<LayerDrawable> {
    const cached = recentContent.get(layer.id);
    recentContent.delete(layer.id);
    if (cached && hasSameLayerContent(cached.layer, layer)) {
        recentContent.set(layer.id, cached);
        return cached.drawable;
    }

    const drawable = drawLayerContent(layer).catch((error: unknown) => {
        if (recentContent.get(layer.id)?.drawable === drawable) recentContent.delete(layer.id);
        const reason = error instanceof Error ? error.message : 'Artwork could not be loaded.';
        throw new Error('Could not render layer "' + layer.name + '". ' + reason, { cause: error });
    });
    recentContent.set(layer.id, { layer, drawable });
    if (recentContent.size > recentContentLimit) {
        const oldestId = recentContent.keys().next().value;
        if (oldestId !== undefined) recentContent.delete(oldestId);
    }
    return drawable;
}

async function drawLayerContent(layer: ArchiveLayer): Promise<LayerDrawable> {
    if (isRasterLayer(layer)) return decodeImage(layer.assetUrl);

    const { width, height } = validateLayerContentSize(layer);
    const drawing = createDrawingContext(width, height);

    if (layer.kind === 'svg') {
        const url = URL.createObjectURL(createSizedSvgLayerBlob(layer.svgSource, width, height));
        try {
            const image = await decodeImage(url);
            drawing.drawImage(image, 0, 0, width, height);
        } catch (error) {
            throw new Error('SVG artwork could not be decoded.', { cause: error });
        } finally {
            URL.revokeObjectURL(url);
        }
    } else if (layer.kind === 'text') {
        const text = layoutText(drawing, layer);
        drawing.scale(width / text.width, height / text.height);
        drawing.fillStyle = layer.color;
        text.lines.forEach((line, index) => {
            drawing.fillText(line, text.x, text.baseline + index * text.lineHeight);
        });
    } else {
        drawing.scale(width / layer.width, height / layer.height);
        paintShape(drawing, layer);
    }
    return drawing.canvas;
}

function layoutText(context: CanvasRenderingContext2D, { text, font, fontSize }: TextStyle) {
    if (!Number.isFinite(fontSize) || fontSize <= 0 || fontSize > maxDrawableEdge) {
        throw new Error('Font size exceeds the supported range.');
    }
    context.font = String(fontSize) + 'px ' + font;
    context.textAlign = 'left';
    context.textBaseline = 'alphabetic';

    const lines = text.split(/\r\n?|\n/);
    const fontMetrics = context.measureText('Mg');
    let ascent = fontMetrics.fontBoundingBoxAscent ?? fontSize;
    let descent = fontMetrics.fontBoundingBoxDescent ?? fontSize * 0.25;
    let left = 0;
    let right = 0;
    for (const line of lines) {
        const metrics = context.measureText(line);
        ascent = Math.max(ascent, metrics.actualBoundingBoxAscent);
        descent = Math.max(descent, metrics.actualBoundingBoxDescent);
        left = Math.max(left, metrics.actualBoundingBoxLeft);
        right = Math.max(right, metrics.actualBoundingBoxRight, metrics.width);
    }

    const lineHeight = Math.ceil(Math.max(fontSize * 1.2, ascent + descent));
    return {
        width: Math.max(1, Math.ceil(left + right)),
        height: Math.max(1, lineHeight * lines.length),
        lines,
        x: left,
        baseline: ascent + (lineHeight - ascent - descent) / 2,
        lineHeight,
    };
}

function paintShape(context: CanvasRenderingContext2D, layer: ArchiveShapeLayer) {
    const { width, height, shape, fill, stroke, strokeWidth } = layer;
    const outline = new Path2D();
    if (shape === 'rectangle') {
        outline.rect(0, 0, width, height);
    } else {
        outline.ellipse(width / 2, height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
    }
    if (fill !== null) {
        context.fillStyle = fill;
        context.fill(outline);
    }
    if (strokeWidth > 0) {
        context.clip(outline);
        context.strokeStyle = stroke;
        context.lineWidth = Math.min(strokeWidth, Math.max(width, height)) * 2;
        context.stroke(outline);
    }
}

function createDrawingContext(width: number, height: number) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas unavailable.');
    return context;
}

async function decodeImage(source: string) {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.src = source;
    try {
        await image.decode();
    } catch (error) {
        throw new Error('Image artwork could not be decoded.', { cause: error });
    }
    return image;
}
