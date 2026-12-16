import JSZip from 'jszip';
import { storage } from '../services/StorageService';
import type { ArchiveStore } from './ArchiveStore';
import { isRasterLayer, type ArchiveImage, type ArchiveLayer, type ArchiveLayerStack } from '../db/types';
import { prepareLayerContent } from '../editor/layerContent';
import { validateSvgLayerSource } from '../editor/svgLayerSource';
import type { LineageStep } from '../lineage/types';
import { lineageStore, type LineageStore } from '../lineage/LineageStore';
import { downloadBlob } from '../download/download';
import { readEditorLineageTransformMask, type EditorLineageTransformMaskAsset } from '../lineage/editorLineageMetadata';
import { parseLocalRunInputAssets, type LocalRunInputAsset, type LocalRunInputAssets } from '../lineage/localRunInputs';
import {
    ARCHIVE_MANIFEST_FILE,
    LINEAGE_MANIFEST_FILE,
    ARCHIVE_MANIFEST_VERSION,
    RASTER_ARCHIVE_MANIFEST_VERSION,
    LINEAGE_MANIFEST_VERSION,
    createEmptyLineageManifest,
    parseArchiveManifest,
    parseLineageManifest,
    type ArchiveManifestImage,
    type ArchiveManifestLayer,
    type ArchiveManifestLayerStack,
} from './ArchiveManifest';

export {
    ARCHIVE_MANIFEST_FILE,
    ARCHIVE_MANIFEST_VERSION,
    LINEAGE_MANIFEST_FILE,
    LINEAGE_MANIFEST_VERSION,
} from './ArchiveManifest';

interface BuildArchiveZipDeps {
    lineageStore: Pick<LineageStore, 'getByArchiveImageId' | 'getById'>;
    createZip?: () => JSZip;
}

interface ImportArchiveZipDeps {
    archiveStore: Pick<ArchiveStore, 'get' | 'save'>;
    lineageStore: Pick<LineageStore, 'getById' | 'save'>;
    loadZip?: (input: Blob | Uint8Array | ArrayBuffer) => Promise<JSZip>;
}

export interface ArchiveImportSummary {
    importedImageIds: string[];
    importedStepIds: string[];
    brokenParentReferences: Array<{ stepId: string; parentStepId: string }>;
    missingAssetFiles: string[];
}

// Rescue only local assets. Unlike a normal archive ZIP, this never queries SQLite.
export async function downloadRecoveryZip() {
    const zip = new JSZip();
    let saved = 0;
    let skipped = 0;
    for (const key of await storage.listKeys()) {
        if (!/^(img|ref|layer)_/.test(key)) continue;
        try {
            const url = await storage.load(key);
            if (!url?.startsWith('data:image/')) throw new Error();
            const name = encodeURIComponent(key);
            if (url.startsWith('data:image/svg+xml;charset=utf-8,')) {
                zip.file(name + '.svg.txt', decodeURIComponent(url.slice(url.indexOf(',') + 1)));
            } else {
                const bytes = await imageUrlToBytes(url);
                const type = rasterMimeType(bytes);
                zip.file(name + '.' + (type ? rasterFileExtension(type) : 'bin'), bytes);
            }
            saved++;
        } catch {
            skipped++;
        }
    }
    if (!saved) throw new Error('No readable archive files found.');
    downloadBlob(await zip.generateAsync({ type: 'blob' }), 'aura-recovery.zip');
    return { saved, skipped };
}

export async function downloadArchiveImagesAsZip(images: ArchiveImage[]) {
    const bytes = await buildArchiveZip(images, { lineageStore });
    const content = new Blob([new Uint8Array(bytes)], { type: 'application/zip' });
    downloadBlob(content, `aura-collection-${Date.now()}.zip`);
}

export async function buildArchiveZip(images: ArchiveImage[], deps: BuildArchiveZipDeps): Promise<Uint8Array> {
    const zip = deps.createZip?.() ?? new JSZip();
    const lineageCollections = await Promise.all(images.map((image) => deps.lineageStore.getByArchiveImageId(image.id)));
    const archiveManifestImages: ArchiveManifestImage[] = [];

    for (const image of images) {
        const imageFileName = getImageFileName(image.id);
        zip.file(imageFileName, await imageUrlToBytes(image.url));

        const references = await Promise.all((image.references ?? []).map(async (reference, index) => {
            const bytes = await imageUrlToBytes(reference);
            const extension = rasterFileExtension(rasterMimeType(bytes) ?? 'image/png');
            const fileName = `aura-${image.id}-reference-${index}.${extension}`;
            zip.file(fileName, bytes);
            return { fileName };
        }));
        const layerStack = image.layerStack ? {
            ...image.layerStack,
            layers: await Promise.all(image.layerStack.layers.map((layer) => addLayerToZip(zip, image, layer))),
        } : undefined;

        archiveManifestImages.push({
            id: image.id,
            prompt: image.prompt,
            quality: image.quality,
            aspectRatio: image.aspectRatio,
            background: image.background,
            timestamp: image.timestamp,
            model: image.model,
            width: image.width,
            height: image.height,
            favorite: image.favorite ? true : undefined,
            style: image.style,
            lighting: image.lighting,
            palette: image.palette,
            actualParameters: image.actualParameters,
            costLedger: image.costLedger,
            imageFileName,
            references,
            layerStack,
        });
    }

    const version = images.some((image) => image.layerStack?.layers.some((layer) => !isRasterLayer(layer)))
        ? ARCHIVE_MANIFEST_VERSION : RASTER_ARCHIVE_MANIFEST_VERSION;
    zip.file(ARCHIVE_MANIFEST_FILE, JSON.stringify(parseArchiveManifest({ version, images: archiveManifestImages }), null, 2));

    const collectedSteps = await collectLineageSteps(lineageCollections, deps.lineageStore);
    const lineageSteps = await addLineageAssetsToZip(zip, collectedSteps);
    zip.file(LINEAGE_MANIFEST_FILE, JSON.stringify(parseLineageManifest({ version: LINEAGE_MANIFEST_VERSION, steps: lineageSteps }), null, 2));

    return zip.generateAsync({ type: 'uint8array' });
}

export async function importArchiveZip(zipInput: Blob | Uint8Array | ArrayBuffer, deps: ImportArchiveZipDeps): Promise<ArchiveImportSummary> {
    const normalizedZipInput = zipInput instanceof Blob ? await zipInput.arrayBuffer() : zipInput;
    const zip = await (deps.loadZip?.(normalizedZipInput) ?? JSZip.loadAsync(normalizedZipInput));
    const archiveFile = zip.file(ARCHIVE_MANIFEST_FILE);
    if (!archiveFile) {
        throw new Error(`Missing ${ARCHIVE_MANIFEST_FILE} in archive ZIP`);
    }
    const archiveManifest = parseArchiveManifest(JSON.parse(await archiveFile.async('text')));
    const lineageFile = zip.file(LINEAGE_MANIFEST_FILE);
    const lineageManifest = lineageFile
        ? parseLineageManifest(JSON.parse(await lineageFile.async('text')))
        : createEmptyLineageManifest();
    const svgSources = await readZipSvgSources(zip, archiveManifest.images);
    const missingAssetFiles: string[] = [];
    const importedImageIds: string[] = [];
    const skippedImageIds = new Set<string>();

    for (const image of archiveManifest.images) {
        const previousMissingCount = missingAssetFiles.length;
        const imageFileName = image.imageFileName ?? getImageFileName(image.id);
        const imageFile = zip.file(imageFileName);
        if (!imageFile) {
            missingAssetFiles.push(imageFileName);
            if (await deps.archiveStore.get(image.id)) skippedImageIds.add(image.id);
            continue;
        }

        const imageUrl = await readRasterDataUrl(imageFile);
        const references: string[] = [];

        for (const reference of image.references) {
            const referenceFile = zip.file(reference.fileName);
            if (!referenceFile) {
                missingAssetFiles.push(reference.fileName);
                continue;
            }

            references.push(await readRasterDataUrl(referenceFile));
        }
        const layerStack = await importLayerStack(zip, svgSources, image.layerStack, missingAssetFiles);
        if (missingAssetFiles.length > previousMissingCount && await deps.archiveStore.get(image.id)) {
            skippedImageIds.add(image.id);
            continue;
        }

        await deps.archiveStore.save({
            id: image.id,
            url: imageUrl,
            prompt: image.prompt,
            quality: image.quality,
            aspectRatio: image.aspectRatio,
            background: image.background,
            timestamp: image.timestamp,
            model: image.model,
            width: image.width,
            height: image.height,
            favorite: image.favorite,
            style: image.style,
            lighting: image.lighting,
            palette: image.palette,
            actualParameters: image.actualParameters,
            costLedger: image.costLedger,
            references,
            layerStack,
        });
        importedImageIds.push(image.id);
    }

    const steps = lineageManifest.steps.filter((step) => !skippedImageIds.has(step.archiveImageId));
    const stepIds = new Set(steps.map((step) => step.id));
    const brokenParentReferences = steps
        .filter((step) => step.parentStepId && !stepIds.has(step.parentStepId))
        .map((step) => ({ stepId: step.id, parentStepId: step.parentStepId! }));

    const importedStepIds: string[] = [];
    for (const step of steps) {
        const hydratedStep = await hydrateLineageAssetsFromZip(zip, step, missingAssetFiles);
        const mask = readEditorLineageTransformMask(hydratedStep.metadata);
        const inputs = parseLocalRunInputAssets(hydratedStep.metadata.localRunInputs);
        const missingReferences = inputs?.kind === 'generation' && inputs.references.some(asset => 'fileName' in asset);
        if ((mask && !mask.dataUrl) || missingReferences) {
            const stored = await deps.lineageStore.getById(step.id);
            if (mask && !mask.dataUrl && stored && readEditorLineageTransformMask(stored.metadata)?.dataUrl) continue;
            if (missingReferences && stored?.archiveImageId === step.archiveImageId && stored.stepType === step.stepType) {
                // Keep the entire saved step. Never combine references from two versions.
                const saved = parseLocalRunInputAssets(stored.metadata.localRunInputs);
                if (saved?.kind === 'generation' && saved.references.length === inputs.references.length
                    && saved.references.every((asset, index) => 'dataUrl' in asset && asset.mimeType === inputs.references[index].mimeType)) continue;
            }
        }
        await deps.lineageStore.save(hydratedStep);
        importedStepIds.push(hydratedStep.id);
    }

    return {
        importedImageIds,
        importedStepIds,
        brokenParentReferences,
        missingAssetFiles,
    };
}

async function collectLineageSteps(stepCollections: LineageStep[][], store: Pick<LineageStore, 'getById'>) {
    const stepsById = new Map<string, LineageStep>();

    for (const collection of stepCollections) {
        for (const step of collection) {
            stepsById.set(step.id, step);
        }
    }

    const visited = new Set(stepsById.keys());
    for (const step of stepsById.values()) {
        const parentId = step.parentStepId;
        if (!parentId || visited.has(parentId)) {
            continue;
        }

        visited.add(parentId);
        const parent = await store.getById(parentId);
        if (parent) {
            stepsById.set(parent.id, parent);
        }
    }

    return Array.from(stepsById.values()).sort((left, right) => left.timestamp.localeCompare(right.timestamp) || left.id.localeCompare(right.id));
}

function getImageFileName(id: string) {
    return `aura-${id}.png`;
}

async function addLineageAssetsToZip(zip: JSZip, steps: LineageStep[]): Promise<LineageStep[]> {
    return Promise.all(steps.map(async (step) => {
        const nextStep = cloneLineageStep(step);
        const transformMask = readEditorLineageTransformMask(nextStep.metadata);
        if (transformMask?.dataUrl) {
            const fileName = `aura-${step.id}-transform-mask.${transformMask.mimeType === 'image/png' ? 'png' : 'bin'}`;
            zip.file(fileName, await imageUrlToBytes(transformMask.dataUrl));
            setTransformMaskAsset(nextStep.metadata, {
                assetId: transformMask.assetId,
                fileName,
                mimeType: transformMask.mimeType,
                ...(transformMask.targetLayerIds ? { targetLayerIds: transformMask.targetLayerIds } : {}),
            });
        }

        const inputs = parseLocalRunInputAssets(nextStep.metadata.localRunInputs);
        if (inputs) {
            nextStep.metadata.localRunInputs = await mapLocalRunInputAssets(inputs, async (asset, role) => {
                if (!('dataUrl' in asset)) return asset;
                const bytes = await imageUrlToBytes(asset.dataUrl);
                const type = rasterMimeType(bytes);
                const fileName = `aura-${step.id}-local-${role}.${type ? rasterFileExtension(type) : 'bin'}`;
                zip.file(fileName, bytes);
                return { fileName, mimeType: type ?? asset.mimeType };
            });
        }

        return nextStep;
    }));
}

async function hydrateLineageAssetsFromZip(zip: JSZip, step: LineageStep, missingAssetFiles: string[]): Promise<LineageStep> {
    const nextStep = cloneLineageStep(step);
    const transformMask = readEditorLineageTransformMask(nextStep.metadata);
    if (transformMask?.fileName && !transformMask.dataUrl) {
        const file = zip.file(transformMask.fileName);
        if (file) {
            setTransformMaskAsset(nextStep.metadata, {
                assetId: transformMask.assetId,
                dataUrl: bytesToDataUrl(await file.async('uint8array'), transformMask.mimeType),
                mimeType: transformMask.mimeType,
                ...(transformMask.targetLayerIds ? { targetLayerIds: transformMask.targetLayerIds } : {}),
            });
        } else {
            missingAssetFiles.push(transformMask.fileName);
        }
    }

    const inputs = parseLocalRunInputAssets(nextStep.metadata.localRunInputs);
    if (inputs) {
        nextStep.metadata.localRunInputs = await mapLocalRunInputAssets(inputs, async (asset) => {
            if (!('fileName' in asset)) return asset;
            const file = zip.file(asset.fileName);
            if (!file) {
                missingAssetFiles.push(asset.fileName);
                return asset;
            }
            const bytes = await file.async('uint8array');
            const mimeType = rasterMimeType(bytes) ?? asset.mimeType;
            return { dataUrl: bytesToDataUrl(bytes, mimeType), mimeType };
        });
    }

    return nextStep;
}

async function mapLocalRunInputAssets(
    assets: LocalRunInputAssets,
    map: (asset: LocalRunInputAsset, role: string) => Promise<LocalRunInputAsset>,
): Promise<LocalRunInputAssets> {
    const references = await Promise.all(assets.references.map((asset, index) => map(asset, `reference-${index + 1}`)));
    if (assets.kind === 'generation') return { ...assets, references };

    const target = await map(assets.target, 'target');
    const compositionContext = assets.compositionContext ? await map(assets.compositionContext, 'context') : undefined;
    return { ...assets, target, references, ...(compositionContext ? { compositionContext } : {}) };
}

// Older archives may label a JPEG as PNG. Check the encoded bytes, even for data URLs.
function rasterMimeType(bytes: Uint8Array) {
    const header = String.fromCharCode(...bytes.subarray(0, 16));
    if (header.startsWith('\x89PNG\r\n\x1a\n') && header.endsWith('IHDR')) return 'image/png';
    if (header.startsWith('\xff\xd8\xff')) return 'image/jpeg';
    if (header.startsWith('RIFF') && header.startsWith('WEBP', 8)) return 'image/webp';
    if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) return 'image/gif';
    if (header.startsWith('ftypavif', 4) || header.startsWith('ftypavis', 4)) return 'image/avif';
    if (header.startsWith('BM') && bytes.length >= 26) return 'image/bmp';
    if (header.startsWith('\0\0\x01\0')) return 'image/x-icon';
}

function rasterFileExtension(mimeType: NonNullable<ReturnType<typeof rasterMimeType>>) {
    return mimeType === 'image/x-icon' ? 'ico' : mimeType.slice('image/'.length);
}

async function addLayerToZip(zip: JSZip, image: ArchiveImage, layer: ArchiveLayer): Promise<ArchiveManifestLayer> {
    const fileName = `aura-${image.id}-layer-${layer.id}`;
    if (isRasterLayer(layer)) {
        const { assetUrl, ...metadata } = layer;
        try {
            if (!assetUrl?.trim()) throw new Error('Missing layer data');
            const bytes = await imageUrlToBytes(assetUrl);
            const mimeType = rasterMimeType(bytes);
            if (!mimeType) throw new Error('Invalid raster image data');
            if (typeof window !== 'undefined') {
                const bitmap = await createImageBitmap(new Blob([bytes], { type: mimeType }));
                bitmap.close();
            }
            const assetFileName = `${fileName}.${rasterFileExtension(mimeType)}`;
            zip.file(assetFileName, bytes);
            return { ...metadata, assetFileName };
        } catch (cause) {
            const title = image.prompt.trim().slice(0, 60);
            const label = title ? `“${title}” (${image.id})` : image.id;
            throw new Error(`Cannot export ${label}. Layer “${layer.name || layer.id}” is missing or unreadable.`, { cause });
        }
    }
    if (layer.kind === 'svg') {
        const { svgSource, ...metadata } = layer;
        validateSvgLayerSource(svgSource);
        const assetFileName = `${fileName}.svg`;
        zip.file(assetFileName, new TextEncoder().encode(svgSource));
        return { ...metadata, assetFileName };
    }
    return layer;
}

async function readZipSvgSources(zip: JSZip, images: ArchiveManifestImage[]): Promise<Map<string, string>> {
    const sources = new Map<string, string>();
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    for (const image of images) {
        for (const layer of image.layerStack?.layers ?? []) {
            if (layer.kind !== 'svg') continue;
            let source = sources.get(layer.assetFileName);
            if (source === undefined) {
                const file = zip.file(layer.assetFileName);
                if (!file) continue;
                const bytes = await file.async('uint8array');
                try {
                    source = decoder.decode(bytes);
                } catch {
                    throw new Error(`Invalid SVG layer source in ${layer.assetFileName}. Expected UTF-8.`);
                }
                sources.set(layer.assetFileName, source);
            }
            await prepareLayerContent({ ...layer, svgSource: source });
        }
    }
    return sources;
}

async function importLayerStack(
    zip: JSZip,
    svgSources: ReadonlyMap<string, string>,
    layerStack: ArchiveManifestLayerStack | undefined,
    missingAssetFiles: string[],
): Promise<ArchiveLayerStack | undefined> {
    if (!layerStack) {
        return undefined;
    }

    const layers: ArchiveLayer[] = [];
    for (const layer of layerStack.layers) {
        if (!('assetFileName' in layer)) {
            layers.push(layer);
            continue;
        }
        const { assetFileName, ...layerMetadata } = layer;
        if (layerMetadata.kind === 'svg') {
            const svgSource = svgSources.get(assetFileName);
            if (svgSource !== undefined) {
                layers.push({ ...layerMetadata, svgSource });
                continue;
            }
        } else {
            const file = zip.file(assetFileName);
            if (file) {
                layers.push({ ...layerMetadata, assetUrl: await readRasterDataUrl(file) });
                continue;
            }
        }
        missingAssetFiles.push(assetFileName);
    }

    return {
        canvasWidth: layerStack.canvasWidth,
        canvasHeight: layerStack.canvasHeight,
        adjustments: layerStack.adjustments,
        // An empty stack lets the Editor use the flattened image as its base.
        layers: layers.some((layer) => layer.kind === 'base') ? layers : [],
    };
}

async function readRasterDataUrl(file: JSZip.JSZipObject) {
    const bytes = await file.async('uint8array');
    return bytesToDataUrl(bytes, rasterMimeType(bytes) ?? 'image/png');
}

function bytesToDataUrl(bytes: Uint8Array, mimeType: string) {
    let binary = '';

    for (const byte of bytes) {
        binary += String.fromCharCode(byte);
    }

    return `data:${mimeType};base64,${btoa(binary)}`;
}

async function imageUrlToBytes(url: string) {
    if (!url.startsWith('data:')) {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`Image request failed (HTTP ${response.status})`);
        return new Uint8Array(await response.arrayBuffer());
    }

    const [metadata, base64Data] = url.split(',', 2);
    if (!metadata || !base64Data) {
        throw new Error('Invalid image data URL');
    }

    const binary = atob(base64Data);
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function cloneLineageStep(step: LineageStep): LineageStep {
    return {
        ...step,
        metadata: JSON.parse(JSON.stringify(step.metadata)) as Record<string, unknown>,
    };
}

function setTransformMaskAsset(metadata: Record<string, unknown>, asset: EditorLineageTransformMaskAsset) {
    const aiEdit = asRecord(metadata.aiEdit);
    if (aiEdit) {
        aiEdit.transformMask = asset;
    }
    metadata.transformMaskAsset = asset;
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}
