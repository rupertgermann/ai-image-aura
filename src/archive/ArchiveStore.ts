import { isRasterLayer, type ArchiveImage, type ArchiveImageSummary, type ArchiveLayerStack } from '../db/types';
import { readImageSize } from '../utils/file';
import { storage, type StorageProvider } from '../services/StorageService';
import { archiveMetadataPort } from '../db/AuraPersistence';
import { createDurableLayerStackMetadata, decodeArchiveSvgSource, encodeArchiveSvgSource, getArchiveImageBlobKey } from './ArchiveAssets';

export type SaveArchiveImageInput = Omit<ArchiveImage, 'id' | 'timestamp'> & {
    id?: string;
    timestamp?: string;
};

export function summarizeImage({ id, prompt, timestamp, quality, favorite, costLedger }: ArchiveImageSummary): ArchiveImageSummary {
    return { id, prompt, timestamp, quality, favorite, costLedger };
}

export interface ArchiveImageWrite {
    get(): Promise<ArchiveImage | null>;
    save(input: SaveArchiveImageInput): Promise<ArchiveImage>;
    remove(): Promise<void>;
}

export interface ArchiveStore {
    withImageWrite<T>(id: string, write: (image: ArchiveImageWrite) => Promise<T>): Promise<T>;
    listSummaries(): Promise<ArchiveImageSummary[]>;
    getPreview(id: string): Promise<string | null>;
    list(): Promise<ArchiveImage[]>;
    get(id: string): Promise<ArchiveImage | null>;
    save(input: SaveArchiveImageInput): Promise<ArchiveImage>;
    setFavorite(id: string, favorite: boolean): Promise<void>;
    remove(id: string): Promise<void>;
}

export type ArchiveMetadataRecord = Omit<ArchiveImage, 'url' | 'references'> & {
    storedUrl: string;
    referenceIds: number[];
    recoveryPlaceholder?: boolean;
};

interface ArchiveMetadataPort {
    listSummaries(): Promise<(ArchiveImageSummary & { inline: boolean })[]>;
    list(): Promise<ArchiveMetadataRecord[]>;
    get(id: string): Promise<ArchiveMetadataRecord | null>;
    save(record: ArchiveMetadataRecord): Promise<void>;
    insertIfAbsent(record: ArchiveMetadataRecord): Promise<void>;
    setFavorite(id: string, favorite: boolean): Promise<void>;
    remove(id: string): Promise<void>;
}

interface CreateArchiveStoreDeps {
    metadata?: ArchiveMetadataPort;
    blobs?: StorageProvider;
    clock?: () => string;
    makeId?: () => string;
}

class LocalArchiveStore implements ArchiveStore {
    private readonly metadata: ArchiveMetadataPort;
    private readonly blobs: StorageProvider;
    private readonly clock: () => string;
    private readonly makeId: () => string;

    constructor(
        metadata: ArchiveMetadataPort,
        blobs: StorageProvider,
        clock: () => string,
        makeId: () => string,
    ) {
        this.metadata = metadata;
        this.blobs = blobs;
        this.clock = clock;
        this.makeId = makeId;
    }

    async listSummaries(): Promise<ArchiveImageSummary[]> {
        const records = await this.metadata.listSummaries();
        const ids = await this.imageBlobIds();
        const recovered = await this.recoverOrphanedImageBlobs(records, ids);
        return [...records.filter((record) => record.inline || ids.has(record.id)), ...recovered].map(summarizeImage);
    }

    async getPreview(id: string): Promise<string | null> {
        const url = await this.blobs.load(getArchiveImageBlobKey(id));
        if (url) return url;
        const record = await this.metadata.get(id);
        return record?.storedUrl.startsWith('data:') ? record.storedUrl : null;
    }

    async list(): Promise<ArchiveImage[]> {
        const records = await this.metadata.list();
        const recovered = await this.recoverOrphanedImageBlobs(records, await this.imageBlobIds());
        const images = await Promise.all([...records, ...recovered].map((record) => this.hydrate(record)));
        return images.filter((image): image is ArchiveImage => image !== null);
    }

    async get(id: string): Promise<ArchiveImage | null> {
        const record = await this.metadata.get(id);
        return record ? this.hydrate(record) : null;
    }

    // Hold one cross-tab lock through the snapshot, both stores and any rollback.
    // The bound operations deliberately do not acquire a second lock.
    async withImageWrite<T>(id: string, write: (image: ArchiveImageWrite) => Promise<T>): Promise<T> {
        return await navigator.locks.request(`aura:archive:${id}`, () => write({
            get: () => this.get(id),
            save: input => this.saveImage(id, input),
            remove: () => this.removeImage(id),
        }));
    }

    save(input: SaveArchiveImageInput): Promise<ArchiveImage> {
        return this.withImageWrite(input.id ?? this.makeId(), image => image.save(input));
    }

    private async saveImage(id: string, input: SaveArchiveImageInput): Promise<ArchiveImage> {
        const existing = await this.metadata.get(id);
        const timestamp = input.timestamp ?? existing?.timestamp ?? this.clock();
        const referenceIds = input.references?.map((_, index) => index) ?? [];
        const layerAssets = new Map<string, string>();
        for (const layer of input.layerStack?.layers ?? []) {
            if (isRasterLayer(layer)) layerAssets.set(layer.id, layer.assetUrl);
            if (layer.kind === 'svg') layerAssets.set(layer.id, encodeArchiveSvgSource(layer.svgSource));
        }
        const previousLayerIds = getLayerAssetIds(existing?.layerStack);
        const snapshot = await captureArchiveAssetSnapshot(this.blobs, id, existing?.referenceIds ?? [], previousLayerIds);
        const touchedReferenceIds = [...new Set([...(existing?.referenceIds ?? []), ...referenceIds])];
        const touchedLayerIds = [...new Set([...previousLayerIds, ...layerAssets.keys()])];
        const durableLayerStack = createDurableLayerStackMetadata(input.layerStack);
        const favoriteMetadata = input.favorite ? { favorite: true } : {};

        try {
            await this.blobs.save(getArchiveImageBlobKey(id), input.url);
            await Promise.all((input.references ?? []).map((reference, index) => this.blobs.save(getArchiveReferenceBlobKey(id, index), reference)));
            const nextReferenceIds = new Set(referenceIds);
            const staleReferenceIds = (existing?.referenceIds ?? []).filter((index) => !nextReferenceIds.has(index));
            await Promise.all(staleReferenceIds.map((index) => this.blobs.remove(getArchiveReferenceBlobKey(id, index))));

            await Promise.all(Array.from(layerAssets, ([layerId, asset]) => this.blobs.save(getArchiveLayerBlobKey(id, layerId), asset)));
            const staleLayerIds = previousLayerIds.filter((layerId) => !layerAssets.has(layerId));
            await Promise.all(staleLayerIds.map((layerId) => this.blobs.remove(getArchiveLayerBlobKey(id, layerId))));

            await this.metadata.save({
                id,
                storedUrl: id,
                prompt: input.prompt,
                quality: input.quality,
                aspectRatio: input.aspectRatio,
                background: input.background,
                timestamp,
                model: input.model,
                width: input.width,
                height: input.height,
                ...favoriteMetadata,
                style: input.style,
                lighting: input.lighting,
                palette: input.palette,
                actualParameters: input.actualParameters,
                costLedger: input.costLedger,
                referenceIds,
                layerStack: durableLayerStack,
            });
        } catch (error) {
            await restoreAfterFailure(error, [
                this.restoreMetadata(id, existing),
                restoreArchiveAssetSnapshot(this.blobs, id, snapshot, touchedReferenceIds, touchedLayerIds),
            ]);
        }

        return {
            id,
            url: input.url,
            prompt: input.prompt,
            quality: input.quality,
            aspectRatio: input.aspectRatio,
            background: input.background,
            timestamp,
            model: input.model,
            width: input.width,
            height: input.height,
            ...favoriteMetadata,
            references: input.references,
            style: input.style,
            lighting: input.lighting,
            palette: input.palette,
            actualParameters: input.actualParameters,
            costLedger: input.costLedger,
            layerStack: input.layerStack,
        };
    }

    setFavorite(id: string, favorite: boolean): Promise<void> {
        return this.withImageWrite(id, () => this.metadata.setFavorite(id, favorite));
    }

    remove(id: string): Promise<void> {
        return this.withImageWrite(id, image => image.remove());
    }

    private async removeImage(id: string): Promise<void> {
        const existing = await this.metadata.get(id);
        const previousLayerIds = getLayerAssetIds(existing?.layerStack);
        const snapshot = await captureArchiveAssetSnapshot(
            this.blobs,
            id,
            existing?.referenceIds ?? [],
            previousLayerIds,
        );
        const touchedReferenceIds = existing?.referenceIds ?? [];
        const touchedLayerIds = previousLayerIds;

        try {
            await this.blobs.remove(getArchiveImageBlobKey(id));
            await Promise.all(touchedReferenceIds.map((index) => this.blobs.remove(getArchiveReferenceBlobKey(id, index))));
            await Promise.all(touchedLayerIds.map((layerId) => this.blobs.remove(getArchiveLayerBlobKey(id, layerId))));
            await this.metadata.remove(id);
        } catch (error) {
            await restoreAfterFailure(error, [
                this.restoreMetadata(id, existing),
                restoreArchiveAssetSnapshot(this.blobs, id, snapshot, touchedReferenceIds, touchedLayerIds),
            ]);
        }
    }

    private async hydrate(record: ArchiveMetadataRecord): Promise<ArchiveImage | null> {
        const [imageUrl, references, layerStack] = await Promise.all([
            this.blobs.load(getArchiveImageBlobKey(record.id)),
            Promise.all(record.referenceIds.map((index) => this.blobs.load(getArchiveReferenceBlobKey(record.id, index)))),
            hydrateLayerStackAssets(this.blobs, record.id, record.layerStack),
        ]);

        const resolvedImageUrl = imageUrl ?? (record.storedUrl.startsWith('data:') ? record.storedUrl : null);
        if (!resolvedImageUrl) {
            return null;
        }

        // Before recoveryPlaceholder existed these defaults were also used for orphans.
        // They warrant checking the pixels, never permission to replace the record.
        const legacyRecovery = record.prompt === 'Recovered image' && record.aspectRatio === '1024x1024'
            && record.quality === 'high' && record.background === 'transparent'
            && !record.actualParameters && record.referenceIds.length === 0;
        const recoveredSize = record.recoveryPlaceholder || legacyRecovery;
        const placeholder = record.width === 1024 && record.height === 1024
            && (record.aspectRatio === 'auto' || recoveredSize);
        const unknown = (record.width ?? 0) <= 0 || (record.height ?? 0) <= 0;
        const measured = !layerStack?.layers.length && (placeholder || unknown)
            ? await readImageSize(resolvedImageUrl) : undefined;

        return {
            id: record.id,
            url: resolvedImageUrl,
            prompt: record.prompt,
            quality: record.quality,
            aspectRatio: recoveredSize && measured ? `${measured.width}x${measured.height}` : record.aspectRatio,
            background: record.background,
            timestamp: record.timestamp,
            model: record.model,
            width: measured?.width ?? record.width,
            height: measured?.height ?? record.height,
            ...(record.favorite ? { favorite: true } : {}),
            references: references.filter((reference): reference is string => reference !== null),
            style: record.style,
            lighting: record.lighting,
            palette: record.palette,
            actualParameters: record.actualParameters,
            costLedger: record.costLedger,
            layerStack,
        };
    }

    private async restoreMetadata(id: string, record: ArchiveMetadataRecord | null) {
        if (record) {
            await this.metadata.save(record);
            return;
        }

        await this.metadata.remove(id);
    }

    private async imageBlobIds() {
        return new Set((await this.blobs.listKeys())
            .map(getArchiveImageIdFromBlobKey)
            .filter((id): id is string => id !== null));
    }

    private async recoverOrphanedImageBlobs(records: ArchiveImageSummary[], ids: Set<string>) {
        const known = new Set(records.map((record) => record.id));
        const orphans = [...ids].filter((id) => !known.has(id)).sort();
        const recovered = await Promise.all(orphans.map((id) => this.recoverOrphanedImageBlob(id)));
        return recovered.filter((record): record is ArchiveMetadataRecord => record !== null);
    }

    private async recoverOrphanedImageBlob(id: string) {
        const url = await this.blobs.load(getArchiveImageBlobKey(id));
        if (!url) return null;
        const size = await readImageSize(url);
        await this.metadata.insertIfAbsent({
            id,
            storedUrl: id,
            recoveryPlaceholder: true,
            prompt: 'Recovered image',
            quality: 'high',
            aspectRatio: size ? `${size.width}x${size.height}` : 'auto',
            background: 'transparent',
            timestamp: this.clock(),
            ...size,
            referenceIds: [],
        });

        // A concurrent save may have won the insert since we enumerated keys.
        return this.metadata.get(id);
    }
}

interface ArchiveAssetSnapshot {
    image: string | null;
    references: Map<number, string>;
    layers: Map<string, string>;
}

const getArchiveReferenceBlobKey = (id: string, index: number) => `ref_${id}_${index}`;

const getArchiveLayerBlobKey = (id: string, layerId: string) => `layer_${id}_${layerId}`;

function getLayerAssetIds(layerStack?: ArchiveLayerStack): string[] {
    return layerStack?.layers.filter((layer) => isRasterLayer(layer) || layer.kind === 'svg').map((layer) => layer.id) ?? [];
}

const getArchiveImageIdFromBlobKey = (key: string) => {
    if (!key.startsWith('img_') || key.length === 'img_'.length) {
        return null;
    }

    return key.slice('img_'.length);
};

async function hydrateLayerStackAssets(
    blobs: Pick<StorageProvider, 'load'>,
    id: string,
    layerStack?: ArchiveLayerStack,
): Promise<ArchiveLayerStack | undefined> {
    if (!layerStack) {
        return undefined;
    }

    const layers = await Promise.all(layerStack.layers.map(async (layer) => {
        const key = getArchiveLayerBlobKey(id, layer.id);
        if (isRasterLayer(layer)) return { ...layer, assetUrl: await blobs.load(key) ?? layer.assetUrl };
        if (layer.kind !== 'svg') return layer;

        const asset = await blobs.load(key);
        let svgSource = '';
        if (asset) {
            try {
                svgSource = decodeArchiveSvgSource(asset);
            } catch {
                // Keep the flattened image available when an editable asset is damaged.
            }
        }
        return { ...layer, svgSource };
    }));

    return { ...layerStack, layers };
}

async function captureArchiveAssetSnapshot(
    blobs: Pick<StorageProvider, 'load'>,
    id: string,
    referenceIds: number[],
    layerIds: string[],
): Promise<ArchiveAssetSnapshot> {
    const [image, references, layers] = await Promise.all([
        blobs.load(getArchiveImageBlobKey(id)),
        Promise.all(referenceIds.map(async (index) => [index, await blobs.load(getArchiveReferenceBlobKey(id, index))] as const)),
        Promise.all(layerIds.map(async (layerId) => [layerId, await blobs.load(getArchiveLayerBlobKey(id, layerId))] as const)),
    ]);

    return {
        image,
        references: new Map(references.filter((entry): entry is readonly [number, string] => entry[1] !== null)),
        layers: new Map(layers.filter((entry): entry is readonly [string, string] => entry[1] !== null)),
    };
}

async function restoreArchiveAssetSnapshot(
    blobs: Pick<StorageProvider, 'save' | 'remove'>,
    id: string,
    snapshot: ArchiveAssetSnapshot,
    touchedReferenceIds: number[],
    touchedLayerIds: string[],
): Promise<void> {
    const referenceIds = [...new Set([...snapshot.references.keys(), ...touchedReferenceIds])];
    const layerIds = [...new Set([...snapshot.layers.keys(), ...touchedLayerIds])];
    const restorations = await Promise.allSettled([
        snapshot.image !== null
            ? blobs.save(getArchiveImageBlobKey(id), snapshot.image)
            : blobs.remove(getArchiveImageBlobKey(id)),
        ...referenceIds.map(async (index) => {
            const previousReference = snapshot.references.get(index);
            if (previousReference !== undefined) {
                await blobs.save(getArchiveReferenceBlobKey(id, index), previousReference);
                return;
            }

            await blobs.remove(getArchiveReferenceBlobKey(id, index));
        }),
        ...layerIds.map(async (layerId) => {
            const previousLayer = snapshot.layers.get(layerId);
            if (previousLayer !== undefined) {
                await blobs.save(getArchiveLayerBlobKey(id, layerId), previousLayer);
                return;
            }

            await blobs.remove(getArchiveLayerBlobKey(id, layerId));
        }),
    ]);
    const failures = restorations.flatMap((result) => result.status === 'rejected' ? [result.reason] : []);
    if (failures.length === 1) {
        throw failures[0];
    }
    if (failures.length > 1) {
        const details = failures.map((error) => error instanceof Error ? error.message : String(error)).join('; ');
        throw new AggregateError(failures, `Archive asset restoration failed: ${details}`);
    }
}

async function restoreAfterFailure(error: unknown, restorations: Promise<void>[]): Promise<never> {
    const results = await Promise.allSettled(restorations);
    const failures = results.flatMap((result) => result.status === 'rejected' ? [result.reason] : []);
    if (failures.length) {
        const errors = [error, ...failures];
        throw new AggregateError(errors, `Archive operation and restoration failed: ${errors.map((cause) => cause instanceof Error ? cause.message : String(cause)).join('; ')}`);
    }
    throw error;
}

export function createArchiveStore(deps: CreateArchiveStoreDeps = {}): ArchiveStore {
    return new LocalArchiveStore(
        deps.metadata ?? archiveMetadataPort,
        deps.blobs ?? storage,
        deps.clock ?? (() => new Date().toISOString()),
        deps.makeId ?? (() => crypto.randomUUID()),
    );
}

export const archiveStore = createArchiveStore();
