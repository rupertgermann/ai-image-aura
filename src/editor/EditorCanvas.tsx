import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Image as KonvaImage, Layer, Rect, Stage, Transformer } from 'react-konva';
import Konva from 'konva';
import type { ArchiveLayer, ArchiveLayerStack } from '../db/types';
import { hasSameLayerContent, prepareLayerContent, type LayerDrawable } from './layerContent';
import { hasAdjustments, type EditorAdjustments } from './layers';
import { applyCompositionAdjustments, buildCanvasFilter, drawAdjustedLayerImage, toCompositeOperation } from './renderLayerStack';

// The editor draws in document pixels and scales the finished stage for display.
Konva.pixelRatio = 1;

interface EditorCanvasProps {
    layerStack: ArchiveLayerStack;
    adjustments: EditorAdjustments;
    selectedLayerIds: string[];
    primarySelectedLayerId: string | null;
    onSelectLayer: (layerId: string, additive?: boolean) => void;
    onContentStatusChange?: (layerStack: ArchiveLayerStack, status: { ready: boolean; error: string | null }) => void;
    onTransformLayer: (layerId: string, patch: { x: number; y: number; width: number; height: number; rotation: number }) => void;
}

function fitLayerCanvases(layer: Konva.Layer, pixelRatio: number) {
    const hit = layer.getHitCanvas();
    if (hit.getPixelRatio() === pixelRatio) return false;

    hit.setPixelRatio(pixelRatio);
    if (layer.hasName('controls')) layer.getCanvas().setPixelRatio(pixelRatio);
    return true;
}

export function EditorCanvas({
    layerStack,
    adjustments,
    selectedLayerIds,
    primarySelectedLayerId,
    onSelectLayer,
    onContentStatusChange,
    onTransformLayer,
}: EditorCanvasProps) {
    const transformerRef = useRef<Konva.Transformer>(null);
    const contentLayerRef = useRef<Konva.Layer>(null);
    const layerRefs = useRef(new Map<string, Konva.Image>());
    const viewportRef = useRef<HTMLDivElement>(null);
    const [viewport, setViewport] = useState({ width: 1, height: 1 });
    useEffect(() => {
        const observer = new ResizeObserver(([entry]) => setViewport({ width: entry.contentRect.width, height: entry.contentRect.height }));
        observer.observe(viewportRef.current!);
        return () => observer.disconnect();
    }, []);
    const { canvasWidth, canvasHeight } = layerStack;
    const scale = Math.max(0.001, Math.min((viewport.width - 32) / canvasWidth, (viewport.height - 32) / canvasHeight, 1));
    const auxiliaryPixelRatio = Math.min(1, Math.max(scale * window.devicePixelRatio, 2 / Math.min(canvasWidth, canvasHeight)));
    const selectedLayer = layerStack.layers.find((layer) => layer.id === primarySelectedLayerId);
    const canTransform = selectedLayer?.visible && !selectedLayer.locked;
    const preparedLayers = usePreparedLayerContent(layerStack, onContentStatusChange);

    useEffect(() => { contentLayerRef.current?.batchDraw(); }, [adjustments]);

    useLayoutEffect(() => {
        const artwork = contentLayerRef.current;
        const controls = transformerRef.current?.getLayer();
        if (artwork && fitLayerCanvases(artwork, auxiliaryPixelRatio)) artwork.drawHit();
        if (controls && fitLayerCanvases(controls, auxiliaryPixelRatio)) controls.draw();
    }, [auxiliaryPixelRatio]);

    useEffect(() => {
        const node = primarySelectedLayerId ? layerRefs.current.get(primarySelectedLayerId) : null;
        if (node && canTransform) {
            transformerRef.current?.nodes([node]);
        } else {
            transformerRef.current?.nodes([]);
        }
        transformerRef.current?.getLayer()?.batchDraw();
    }, [canTransform, primarySelectedLayerId, layerStack]);

    return (
        <div ref={viewportRef} className="editor-canvas-frame">
        <Stage
            key={`${canvasWidth}x${canvasHeight}`}
            width={canvasWidth}
            height={canvasHeight}
            className="editor-stage"
            style={{ width: canvasWidth, height: canvasHeight, transform: `translate(-50%, -50%) scale(${scale})` }}
            onAdd={({ child }: Konva.KonvaEventObject<unknown>) => {
                // Konva emits add before sizing and drawing the new layer.
                if (child instanceof Konva.Layer) fitLayerCanvases(child, auxiliaryPixelRatio);
            }}
            onMouseDown={(event) => {
                if (event.target === event.target.getStage()) {
                    onSelectLayer('base');
                }
            }}
        >
            <Layer
                ref={contentLayerRef}
                onDraw={() => {
                    const context = contentLayerRef.current?.getCanvas().getContext()._context;
                    if (!context) return;
                    const { style } = context.canvas;
                    // Keep transforms responsive when the settled pixels require software filters.
                    if (typeof context.filter !== 'string' && hasAdjustments(adjustments)
                        && (Konva.isDragging() || transformerRef.current?.isTransforming())) {
                        style.filter = buildCanvasFilter(adjustments);
                        style.clipPath = 'inset(0)';
                        return;
                    }
                    if (style.filter) {
                        style.removeProperty('filter');
                        style.removeProperty('clip-path');
                    }
                    applyCompositionAdjustments(context, adjustments);
                }}
            >
                {layerStack.layers.map((layer) => (
                    <CanvasLayerImage
                        key={layer.id}
                        layer={layer}
                        image={getPreparedDrawable(preparedLayers, layer)}
                        setNode={(node) => {
                            if (node) {
                                layerRefs.current.set(layer.id, node);
                            } else {
                                layerRefs.current.delete(layer.id);
                            }
                        }}
                        onSelect={(additive) => onSelectLayer(layer.id, additive)}
                        onTransform={(patch) => onTransformLayer(layer.id, patch)}
                    />
                ))}
            </Layer>
            <Layer name="controls">
                {layerStack.layers.filter((layer) => layer.visible && selectedLayerIds.includes(layer.id)
                    && (layer.locked || layer.id !== primarySelectedLayerId)).map((layer) => (
                    <Rect
                        key={layer.id}
                        x={layer.x + layer.width / 2}
                        y={layer.y + layer.height / 2}
                        offsetX={layer.width / 2}
                        offsetY={layer.height / 2}
                        width={layer.width}
                        height={layer.height}
                        rotation={layer.rotation}
                        stroke="#b45f06"
                        strokeWidth={1 / scale}
                        strokeScaleEnabled={false}
                        listening={false}
                    />
                ))}
                <Transformer
                    ref={transformerRef}
                    rotateEnabled
                    anchorSize={10 / scale}
                    rotateAnchorOffset={50 / scale}
                    anchorStrokeWidth={1 / scale}
                    borderStrokeWidth={1 / scale}
                    enabledAnchors={['top-left', 'top-right', 'bottom-left', 'bottom-right']}
                    keepRatio
                    shiftBehavior={selectedLayer?.kind === 'text' ? 'none' : 'default'}
                    flipEnabled={false}
                />
            </Layer>
        </Stage>
        </div>
    );
}

function CanvasLayerImage({
    layer,
    image,
    setNode,
    onSelect,
    onTransform,
}: {
    layer: ArchiveLayer;
    image: LayerDrawable | undefined;
    setNode: (node: Konva.Image | null) => void;
    onSelect: (additive: boolean) => void;
    onTransform: (patch: { x: number; y: number; width: number; height: number; rotation: number }) => void;
}) {
    const imageRef = useRef<Konva.Image>(null);

    useEffect(() => {
        setNode(imageRef.current);
        return () => setNode(null);
    }, [setNode]);

    if (!layer.visible) {
        return null;
    }

    return (
        <KonvaImage
            ref={imageRef}
            image={image}
            x={layer.x + layer.width / 2}
            y={layer.y + layer.height / 2}
            offsetX={layer.width / 2}
            offsetY={layer.height / 2}
            width={layer.width}
            height={layer.height}
            rotation={layer.rotation}
            opacity={layer.opacity}
            globalCompositeOperation={toCompositeOperation(layer.blendMode)}
            draggable={!layer.locked}
            sceneFunc={image && layer.adjustments ? (context, node) => drawAdjustedLayerImage(context._context, image, {
                width: node.width(),
                height: node.height(),
                adjustments: layer.adjustments,
            }) : undefined}
            onMouseDown={(event) => {
                event.cancelBubble = true;
                onSelect(event.evt.shiftKey || event.evt.metaKey);
            }}
            onDragEnd={(event) => {
                onTransform({
                    x: event.target.x() - layer.width / 2,
                    y: event.target.y() - layer.height / 2,
                    width: layer.width,
                    height: layer.height,
                    rotation: layer.rotation,
                });
            }}
            onTransformEnd={(event) => {
                const node = event.target;
                const width = Math.max(1, node.width() * node.scaleX());
                const height = Math.max(1, node.height() * node.scaleY());
                const patch = {
                    x: node.x() - width / 2,
                    y: node.y() - height / 2,
                    width,
                    height,
                    rotation: node.rotation(),
                };
                node.scale({ x: 1, y: 1 });
                node.position({ x: layer.x + layer.width / 2, y: layer.y + layer.height / 2 });
                node.rotation(layer.rotation);
                onTransform(patch);
            }}
        />
    );
}

type LayerContentById<Drawable> = Map<string, { layer: ArchiveLayer; drawable: Drawable }>;

function getPreparedDrawable<Drawable>(prepared: LayerContentById<Drawable>, layer: ArchiveLayer) {
    const entry = prepared.get(layer.id);
    return entry && hasSameLayerContent(entry.layer, layer) ? entry.drawable : undefined;
}

function usePreparedLayerContent(
    layerStack: ArchiveLayerStack,
    onContentStatusChange: EditorCanvasProps['onContentStatusChange'],
) {
    const [prepared, setPrepared] = useState<LayerContentById<LayerDrawable>>(new Map());
    const requests = useRef<LayerContentById<Promise<LayerDrawable>>>(new Map());

    useEffect(() => {
        let cancelled = false;
        const visibleLayers = layerStack.layers.filter((layer) => layer.visible);
        const artwork = visibleLayers.map((layer) => ({
            layer,
            drawable: getPreparedDrawable(requests.current, layer) ?? prepareLayerContent(layer),
        }));
        requests.current = new Map(artwork.map((entry) => [entry.layer.id, entry]));
        void Promise.allSettled(artwork.map((entry) => entry.drawable)).then((results) => {
            if (cancelled) return;

            const next: LayerContentById<LayerDrawable> = new Map();
            let error: string | null = null;
            results.forEach((result, index) => {
                const layer = visibleLayers[index];
                if (result.status === 'fulfilled') {
                    next.set(layer.id, { layer, drawable: result.value });
                } else {
                    requests.current.delete(layer.id);
                    error ??= result.reason instanceof Error ? result.reason.message : 'Layer artwork could not be loaded.';
                }
            });
            setPrepared(next);
            onContentStatusChange?.(layerStack, { ready: error === null, error });
        });

        return () => {
            cancelled = true;
            onContentStatusChange?.(layerStack, { ready: false, error: null });
        };
    }, [layerStack, onContentStatusChange]);

    return prepared;
}
