import { archiveMetadataPort, lineageMetadataPort } from '../db/AuraPersistence';
import { storage, type StorageProvider } from '../services/StorageService';
import { getArchiveImageBlobKey } from './ArchiveAssets';
import {
    createEmptyLineageManifest,
    createLayerStackMetadata,
    parseArchiveManifest,
    parseLineageManifest,
} from './ArchiveManifest';

interface RecoveryDeps {
    metadata?: Pick<typeof archiveMetadataPort, 'recover'>;
    blobs?: Pick<StorageProvider, 'load'>;
    lineage?: Pick<typeof lineageMetadataPort, 'insertIfAbsent'>;
}

export interface ArchiveManifestRecoverySummary {
    restoredImages: number;
    skippedMissingImageBlobs: string[];
    restoredLineageSteps: number;
    conflictingImageIds: string[];
    conflictingStepIds: string[];
}

export async function recoverArchiveMetadataFromManifests(
    archiveManifestValue: unknown,
    lineageManifestValue?: unknown,
    deps: RecoveryDeps = {},
): Promise<ArchiveManifestRecoverySummary> {
    const metadata = deps.metadata ?? archiveMetadataPort;
    const blobs = deps.blobs ?? storage;
    const lineage = deps.lineage ?? lineageMetadataPort;
    const archiveManifest = parseArchiveManifest(archiveManifestValue);
    const lineageManifest = lineageManifestValue ? parseLineageManifest(lineageManifestValue) : createEmptyLineageManifest();
    const skippedMissingImageBlobs: string[] = [];
    const conflictingImageIds: string[] = [];
    const conflictingStepIds: string[] = [];
    let restoredImages = 0;
    let restoredLineageSteps = 0;

    for (const image of archiveManifest.images) {
        const imageUrl = await blobs.load(getArchiveImageBlobKey(image.id));
        if (!imageUrl) {
            skippedMissingImageBlobs.push(image.id);
            continue;
        }

        const restored = await metadata.recover({
            id: image.id,
            storedUrl: image.id,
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
            referenceIds: image.references.map((_, index) => index),
            layerStack: image.layerStack ? createLayerStackMetadata(image.layerStack) : undefined,
        });
        if (restored) restoredImages++;
        else conflictingImageIds.push(image.id);
    }

    for (const step of lineageManifest.steps) {
        if (await lineage.insertIfAbsent(step)) restoredLineageSteps++;
        else conflictingStepIds.push(step.id);
    }

    return {
        restoredImages,
        skippedMissingImageBlobs,
        restoredLineageSteps,
        conflictingImageIds,
        conflictingStepIds,
    };
}
