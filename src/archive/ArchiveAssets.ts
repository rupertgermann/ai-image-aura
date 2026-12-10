import { isRasterLayer, type ArchiveLayerStack } from '../db/types';
import { validateSvgLayerSource } from '../editor/svgLayerSource';

export const getArchiveImageBlobKey = (id: string) => `img_${id}`;

const SVG_LAYER_DATA_URL_PREFIX = 'data:image/svg+xml;charset=utf-8,';

export function encodeArchiveSvgSource(source: string): string {
    validateSvgLayerSource(source);
    return SVG_LAYER_DATA_URL_PREFIX + encodeURIComponent(source);
}

export function decodeArchiveSvgSource(asset: string): string {
    if (!asset.startsWith(SVG_LAYER_DATA_URL_PREFIX)) throw new Error('Invalid SVG layer asset');
    const source = decodeURIComponent(asset.slice(SVG_LAYER_DATA_URL_PREFIX.length));
    validateSvgLayerSource(source);
    return source;
}

export function createDurableLayerStackMetadata(layerStack?: ArchiveLayerStack): ArchiveLayerStack | undefined {
    if (!layerStack) {
        return undefined;
    }

    return {
        ...layerStack,
        layers: layerStack.layers.map((layer) => {
            if (isRasterLayer(layer)) return { ...layer, assetUrl: '' };
            if (layer.kind === 'svg') return { ...layer, svgSource: '' };
            return layer;
        }),
    };
}
