import { useEffect, useRef, useState } from 'react';
import { Image as KonvaImage, Layer, Rect, Stage, Transformer } from 'react-konva';
import Konva from 'konva';
import type { ArchiveLayer, ArchiveLayerStack } from '../db/types';
import type { EditorAdjustments } from './layers';
import { applyCompositionAdjustments, drawAdjustedLayerImage, toCompositeOperation } from './renderLayerStack';

// The editor draws in document pixels and scales the finished stage for display.
Konva.pixelRatio = 1;

interface EditorCanvasProps {
    layerStack: ArchiveLayerStack;
    adjustments: EditorAdjustments;
    selectedLayerIds: string[];
    primarySelectedLayerId: string | null;
    onSelectLayer: (layerId: string, additive?: boolean) => void;
    onTransformLayer: (layerId: string, patch: { x: number; y: number; width: number; height: number; rotation: number }) => void;
}

export function EditorCanvas({
    layerStack,
    adjustments,
    selectedLayerIds,
    primarySelectedLayerId,
    onSelectLayer,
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
    const scale = Math.max(0.001, Math.min((viewport.width - 32) / layerStack.canvasWidth, (viewport.height - 32) / layerStack.canvasHeight, 1));
    const selectedLayer = layerStack.layers.find((layer) => layer.id === primarySelectedLayerId);
    const canTransform = selectedLayer?.visible && !selectedLayer.locked;

    useEffect(() => { contentLayerRef.current?.batchDraw(); }, [adjustments]);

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
            width={layerStack.canvasWidth}
            height={layerStack.canvasHeight}
            className="editor-stage"
            style={{ width: layerStack.canvasWidth, height: layerStack.canvasHeight, transform: `translate(-50%, -50%) scale(${scale})` }}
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
                    if (context) applyCompositionAdjustments(context, adjustments);
                }}
            >
                {layerStack.layers.map((layer) => (
                    <CanvasLayerImage
                        key={layer.id}
                        layer={layer}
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
            <Layer>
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
                />
            </Layer>
        </Stage>
        </div>
    );
}

function CanvasLayerImage({
    layer,
    setNode,
    onSelect,
    onTransform,
}: {
    layer: ArchiveLayer;
    setNode: (node: Konva.Image | null) => void;
    onSelect: (additive: boolean) => void;
    onTransform: (patch: { x: number; y: number; width: number; height: number; rotation: number }) => void;
}) {
    const image = useLoadedImage(layer.assetUrl);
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
            image={image ?? undefined}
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
                node.scaleX(1);
                node.scaleY(1);
                onTransform({
                    x: node.x() - width / 2,
                    y: node.y() - height / 2,
                    width,
                    height,
                    rotation: node.rotation(),
                });
            }}
        />
    );
}

function useLoadedImage(source: string) {
    const [image, setImage] = useState<HTMLImageElement | null>(null);

    useEffect(() => {
        let cancelled = false;
        const nextImage = new Image();
        nextImage.crossOrigin = 'anonymous';
        nextImage.onload = () => {
            if (!cancelled) {
                setImage(nextImage);
            }
        };
        nextImage.onerror = () => {
            if (!cancelled) {
                setImage(null);
            }
        };
        nextImage.src = source;

        return () => {
            cancelled = true;
        };
    }, [source]);

    return image;
}
