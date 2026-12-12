import JSZip from 'jszip';
import { describe, expect, it, vi } from 'vitest';
import { createAutopilotSession } from '../autopilot/AutopilotSession';
import { saveGenerateResultSlots } from '../generate-session/useGenerateController';
import { DEFAULT_GENERATE_DRAFT } from '../generate-session/GenerateSession';
import { saveArchiveImage } from './saveArchiveImage';
import { loadLineageTimeline } from '../lineage/loadLineageTimeline';
import type { ArchiveStore } from './ArchiveStore';
import { isRasterLayer, type ArchiveImage } from '../db/types';
import { buildArchiveZip, importArchiveZip, LINEAGE_MANIFEST_FILE } from './ArchiveTransfer';
import { createLineageStore, type LineageMetadataPort, type LineageStep, type LineageStore } from '../lineage/LineageStore';
import { OPENAI_IMAGE_MODEL, OPENAI_RESPONSES_MODEL } from '../utils/openaiModels';
import type { EditorLineageMetadata, EditorLineageTransformMaskAsset } from '../lineage/editorLineageMetadata';

const blackPixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==';
const whitePixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==';

class InMemoryLineageMetadataPort implements LineageMetadataPort {
    private readonly steps = new Map<string, LineageStep>();

    async save(step: LineageStep): Promise<void> {
        this.steps.set(step.id, step);
    }

    async getById(id: string): Promise<LineageStep | null> {
        return this.steps.get(id) ?? null;
    }

    async getByArchiveImageId(archiveImageId: string): Promise<LineageStep[]> {
        return Array.from(this.steps.values())
            .filter((step) => step.archiveImageId === archiveImageId)
            .sort(compareSteps);
    }

    async getChildren(parentStepId: string): Promise<LineageStep[]> {
        return Array.from(this.steps.values())
            .filter((step) => step.parentStepId === parentStepId)
            .sort(compareSteps);
    }
}

class InMemoryArchiveStore implements Pick<ArchiveStore, 'get' | 'save'> {
    readonly images = new Map<string, ArchiveImage>();

    async get(id: string) {
        return this.images.get(id) ?? null;
    }

    async save(input: ArchiveImage): Promise<ArchiveImage> {
        this.images.set(input.id, input);
        return input;
    }
}

describe('ArchiveTransfer', () => {

    it('preserves real Autopilot history after Generate saves a fresh archive ID and ZIP restores into empty stores', async () => {
        let nextStepId = 0;
        const sourceLineage = createLineageStore({
            metadata: new InMemoryLineageMetadataPort(),
            makeId: () => `step-${++nextStepId}`,
        });
        const result = await createAutopilotSession({
            goal: 'Bright cinematic image',
            initialPrompt: 'first prompt',
            settings: {
                model: OPENAI_IMAGE_MODEL,
                controls: { quality: 'high', size: '1024x1024', background: 'transparent', batchSize: 1 },
                style: 'none', lighting: 'none', palette: 'none', referenceImages: [],
            },
            imageCredential: 'stub',
            getProviderCredential: () => 'stub',
            maxIterations: 2,
            generate: vi.fn()
                .mockResolvedValueOnce({ imageDataUrl: 'data:image/png;base64,b25l' })
                .mockResolvedValueOnce({ imageDataUrl: 'data:image/png;base64,dHdv' }),
            lineageStore: sourceLineage,
            makeRunId: () => 'round-trip',
        }, {
            reasoningClient: {
                createResponse: vi.fn()
                    .mockResolvedValueOnce({ outputText: JSON.stringify({ score: 30, feedback: ['Improve lighting'] }) })
                    .mockResolvedValueOnce({ outputText: 'better prompt' })
                    .mockResolvedValueOnce({ outputText: JSON.stringify({ score: 95, feedback: ['Goal reached'] }) }),
            },
        }).run();
        expect(result.status).toBe('satisfied');
        expect(result.iterations.map((iteration) => iteration.archiveImageId)).toEqual([
            'autopilot:round-trip:iteration:1', 'autopilot:round-trip:iteration:2',
        ]);
        const best = result.bestIteration!;
        const sourceArchive = new InMemoryArchiveStore();
        await saveGenerateResultSlots({
            results: [{ slotIndex: 0, status: 'success', imageUrl: best.imageDataUrl, isSaved: false, archiveImageId: best.archiveImageId }],
            draft: DEFAULT_GENERATE_DRAFT,
            runDraft: DEFAULT_GENERATE_DRAFT,
            usedReferences: [],
            runLineageSource: { archiveImageId: best.archiveImageId, stepId: best.stepId },
            serializeReferences: async () => [],
            saveImage: (request) => saveArchiveImage(request, {
                archive: {
                    withImageWrite: (id, write) => write({
                        get: () => sourceArchive.get(id),
                        save: sourceArchive.save.bind(sourceArchive),
                        remove: async () => { sourceArchive.images.delete(id); },
                    }),
                },
                lineage: sourceLineage,
            }),
            createArchiveImageId: () => 'saved-image',
        });
        const before = await loadLineageTimeline('saved-image', sourceLineage);
        expect(before.entries.map((step) => step.id)).toEqual(['step-1', 'step-2', 'step-3']);
        const sourceImages = [...sourceArchive.images.values()];
        expect(sourceImages.map((image) => image.id)).toEqual(['saved-image']);

        const importedArchive = new InMemoryArchiveStore();
        const importedLineage = createStore();
        const summary = await importArchiveZip(await buildArchiveZip(sourceImages, { lineageStore: sourceLineage }), {
            archiveStore: importedArchive,
            lineageStore: importedLineage,
        });

        expect(summary.importedStepIds).toEqual(['step-1', 'step-2', 'step-3']);
        expect(summary.brokenParentReferences).toEqual([]);
        expect(summary.missingAssetFiles).toEqual([]);
        expect(importedArchive.images.get('saved-image')?.url).toBe(best.imageDataUrl);
        expect(await loadLineageTimeline('saved-image', importedLineage)).toEqual(before);
        for (const id of summary.importedStepIds) {
            expect(await importedLineage.getById(id)).toEqual(await sourceLineage.getById(id));
        }
    });

    it('includes shared ancestors once when exporting only their descendants', async () => {
        const sourceLineage = createStore();
        await seedLineage(sourceLineage);
        const summary = await importArchiveZip(await buildArchiveZip(createImages().slice(1), { lineageStore: sourceLineage }), {
            archiveStore: new InMemoryArchiveStore(),
            lineageStore: createStore(),
        });

        expect(summary.importedImageIds).toEqual(['image-2', 'image-3']);
        expect(summary.importedStepIds).toEqual(['step-1', 'step-2', 'step-3', 'step-4']);
        expect(summary.brokenParentReferences).toEqual([]);
    });

    it.each(['cycle', 'missing-parent'])('terminates ancestor traversal for %s and retains parent links', async (parentStepId) => {
        const sourceLineage = createStore();
        await sourceLineage.save({
            id: 'cycle', archiveImageId: 'image-1', parentStepId: 'ancestor',
            stepType: 'generation', timestamp: '2026-04-04T10:00:00.000Z', metadata: {},
        });
        await sourceLineage.save({
            id: 'ancestor', archiveImageId: 'unselected-image', parentStepId,
            stepType: 'generation', timestamp: '2026-04-04T09:00:00.000Z', metadata: {},
        });
        const importedLineage = createStore();
        const summary = await importArchiveZip(await buildArchiveZip([createImages()[0]!], { lineageStore: sourceLineage }), {
            archiveStore: new InMemoryArchiveStore(),
            lineageStore: importedLineage,
        });

        expect(summary.importedStepIds).toEqual(['ancestor', 'cycle']);
        expect(summary.brokenParentReferences).toEqual(parentStepId === 'cycle' ? [] : [
            { stepId: 'ancestor', parentStepId: 'missing-parent' },
        ]);
        expect(await importedLineage.getById('ancestor')).toEqual(await sourceLineage.getById('ancestor'));
        expect(await importedLineage.getById('cycle')).toEqual(await sourceLineage.getById('cycle'));
    });

    it('round-trips typed Generate, Editor, and Autopilot lineage metadata without changing the lineage manifest version', async () => {
        const sourceLineage = createStore();
        const generateMetadata = createTypedGenerateMetadata();
        const editorMetadata = createTypedEditorMetadata();
        const autopilotMetadata = createTypedAutopilotMetadata();
        await sourceLineage.save({
            id: 'typed-generate-step',
            archiveImageId: 'image-1',
            parentStepId: null,
            stepType: 'reference-generation',
            timestamp: '2026-04-04T09:00:00.000Z',
            metadata: generateMetadata,
        });
        await sourceLineage.save({
            id: 'typed-editor-step',
            archiveImageId: 'image-1',
            parentStepId: 'typed-generate-step',
            stepType: 'ai-edit',
            timestamp: '2026-04-04T10:00:00.000Z',
            metadata: editorMetadata,
        });
        await sourceLineage.save({
            id: 'typed-autopilot-step',
            archiveImageId: 'image-1',
            parentStepId: 'typed-editor-step',
            stepType: 'autopilot-iteration',
            timestamp: '2026-04-04T11:00:00.000Z',
            metadata: autopilotMetadata,
        });

        const zipBytes = await buildArchiveZip([createImages()[0]!], { lineageStore: sourceLineage });
        const zip = await JSZip.loadAsync(zipBytes);
        const manifest = JSON.parse(await zip.file(LINEAGE_MANIFEST_FILE)!.async('text')) as {
            version: number;
            steps: LineageStep[];
        };

        expect(manifest.version).toBe(1);
        expect(manifest.steps).toEqual([
            expect.objectContaining({
                id: 'typed-generate-step',
                metadata: generateMetadata,
            }),
            expect.objectContaining({
                id: 'typed-editor-step',
                metadata: editorMetadata,
            }),
            expect.objectContaining({
                id: 'typed-autopilot-step',
                metadata: autopilotMetadata,
            }),
        ]);

        const importedLineage = createStore();
        const summary = await importArchiveZip(zipBytes, {
            archiveStore: new InMemoryArchiveStore(),
            lineageStore: importedLineage,
        });

        expect(summary.importedStepIds).toEqual(['typed-generate-step', 'typed-editor-step', 'typed-autopilot-step']);
        await expect(importedLineage.getByArchiveImageId('image-1')).resolves.toEqual([
            expect.objectContaining({
                id: 'typed-generate-step',
                metadata: generateMetadata,
            }),
            expect.objectContaining({
                id: 'typed-editor-step',
                metadata: editorMetadata,
            }),
            expect.objectContaining({
                id: 'typed-autopilot-step',
                metadata: autopilotMetadata,
            }),
        ]);
    });

    it('exports transform mask lineage assets as ZIP files and hydrates them on import', async () => {
        const sourceLineage = createStore();
        const maskedMetadata = createTypedEditorMetadata();
        maskedMetadata.aiEdit.transformMask = {
            assetId: 'image-1:transform-mask',
            dataUrl: 'data:image/png;base64,bWFzaw==',
            mimeType: 'image/png',
        };
        maskedMetadata.transformMaskAsset = maskedMetadata.aiEdit.transformMask;
        await sourceLineage.save({
            id: 'masked-editor-step',
            archiveImageId: 'ancestor-image',
            parentStepId: null,
            stepType: 'ai-edit',
            timestamp: '2026-04-04T10:00:00.000Z',
            metadata: maskedMetadata,
        });

        await sourceLineage.save({
            id: 'saved-mask-child', archiveImageId: 'image-1', parentStepId: 'masked-editor-step',
            stepType: 'save-as-copy', timestamp: '2026-04-04T11:00:00.000Z', metadata: {},
        });

        const zipBytes = await buildArchiveZip([createImages()[0]!], { lineageStore: sourceLineage });
        const zip = await JSZip.loadAsync(zipBytes);
        const maskFileName = 'aura-masked-editor-step-transform-mask.png';
        const manifest = JSON.parse(await zip.file(LINEAGE_MANIFEST_FILE)!.async('text')) as {
            steps: LineageStep[];
        };

        expect(await zip.file(maskFileName)?.async('text')).toBe('mask');
        expect(manifest.steps[0]?.metadata).toEqual(expect.objectContaining({
            aiEdit: expect.objectContaining({
                transformMask: {
                    assetId: 'image-1:transform-mask',
                    fileName: maskFileName,
                    mimeType: 'image/png',
                },
            }),
            transformMaskAsset: {
                assetId: 'image-1:transform-mask',
                fileName: maskFileName,
                mimeType: 'image/png',
            },
        }));
        expect(JSON.stringify(manifest.steps[0]?.metadata)).not.toContain('data:image/png');

        const importedLineage = createStore();
        await importArchiveZip(zipBytes, {
            archiveStore: new InMemoryArchiveStore(),
            lineageStore: importedLineage,
        });

        await expect(importedLineage.getByArchiveImageId('ancestor-image')).resolves.toEqual([
            expect.objectContaining({
                id: 'masked-editor-step',
                metadata: expect.objectContaining({
                    aiEdit: expect.objectContaining({
                        transformMask: {
                            assetId: 'image-1:transform-mask',
                            dataUrl: 'data:image/png;base64,bWFzaw==',
                            mimeType: 'image/png',
                        },
                    }),
                    transformMaskAsset: {
                        assetId: 'image-1:transform-mask',
                        dataUrl: 'data:image/png;base64,bWFzaw==',
                        mimeType: 'image/png',
                    },
                }),
            }),
        ]);
    });

    it('round-trips archive images and lineage relationships through ZIP import', async () => {
        const sourceLineage = createStore();
        const sourceImages = [...createImages(), createLayeredImage()];
        sourceImages[0] = {
            ...sourceImages[0],
            url: 'data:image/png;base64,aW1hZ2U=',
            references: ['data:image/png;base64,cmVmZXJlbmNl'],
        };
        await seedLineage(sourceLineage);

        const zipBytes = await buildArchiveZip(sourceImages, { lineageStore: sourceLineage });
        const archiveStore = new InMemoryArchiveStore();
        const importedLineage = createStore();

        const summary = await importArchiveZip(zipBytes, {
            archiveStore,
            lineageStore: importedLineage,
        });

        expect(summary.brokenParentReferences).toEqual([]);
        expect(summary.missingAssetFiles).toEqual([]);
        expect(summary.importedImageIds).toEqual(['image-1', 'image-2', 'image-3', 'layered-image']);
        expect(summary.importedStepIds).toEqual(['step-1', 'step-2', 'step-3', 'step-4']);
        expect(Array.from(archiveStore.images.keys())).toEqual(['image-1', 'image-2', 'image-3', 'layered-image']);
        expect(archiveStore.images.get('image-1')?.url).toBe('data:image/png;base64,aW1hZ2U=');
        expect(archiveStore.images.get('image-1')?.references).toEqual(['data:image/png;base64,cmVmZXJlbmNl']);
        expect(archiveStore.images.get('layered-image')?.layerStack?.layers.map((layer) => layer.id)).toEqual(['base', 'upload']);

        await expect(importedLineage.getByArchiveImageId('image-1')).resolves.toEqual([
            expect.objectContaining({ id: 'step-1', stepType: 'generation', parentStepId: null }),
            expect.objectContaining({ id: 'step-2', stepType: 'overwrite', parentStepId: 'step-1' }),
        ]);
        await expect(importedLineage.getByArchiveImageId('image-2')).resolves.toEqual([
            expect.objectContaining({ id: 'step-3', stepType: 'ai-edit', parentStepId: 'step-2' }),
        ]);
        await expect(importedLineage.getByArchiveImageId('image-3')).resolves.toEqual([
            expect.objectContaining({ id: 'step-4', stepType: 'save-as-copy', parentStepId: 'step-2' }),
        ]);
    });

    it('round-trips favorite flags through the archive manifest', async () => {
        const sourceImages = createImages();
        sourceImages[0] = {
            ...sourceImages[0]!,
            favorite: true,
        };

        const zipBytes = await buildArchiveZip(sourceImages, { lineageStore: createStore() });
        const zip = await JSZip.loadAsync(zipBytes);
        const manifest = JSON.parse(await zip.file('archive-manifest.json')!.async('text')) as {
            images: Array<{ id: string; favorite?: boolean }>;
        };

        expect(manifest.images).toEqual([
            expect.objectContaining({ id: 'image-1', favorite: true }),
            expect.not.objectContaining({ id: 'image-2', favorite: true }),
            expect.not.objectContaining({ id: 'image-3', favorite: true }),
        ]);

        const archiveStore = new InMemoryArchiveStore();
        await importArchiveZip(zipBytes, {
            archiveStore,
            lineageStore: createStore(),
        });

        expect(archiveStore.images.get('image-1')?.favorite).toBe(true);
        expect(archiveStore.images.get('image-2')?.favorite).toBeUndefined();
    });

    it('round-trips actual parameters through the archive manifest', async () => {
        const actualParameters = {
            revisedPrompt: 'refined prompt',
            size: '1536x1024',
            quality: 'high',
            elapsedMs: 930,
        };
        const sourceImages = createImages();
        sourceImages[0] = {
            ...sourceImages[0]!,
            actualParameters,
        };

        const zipBytes = await buildArchiveZip(sourceImages, { lineageStore: createStore() });
        const zip = await JSZip.loadAsync(zipBytes);
        const manifest = JSON.parse(await zip.file('archive-manifest.json')!.async('text')) as {
            images: Array<{ id: string; actualParameters?: unknown }>;
        };

        expect(manifest.images).toEqual([
            expect.objectContaining({ id: 'image-1', actualParameters }),
            expect.not.objectContaining({ id: 'image-2', actualParameters: expect.anything() }),
            expect.not.objectContaining({ id: 'image-3', actualParameters: expect.anything() }),
        ]);

        const archiveStore = new InMemoryArchiveStore();
        await importArchiveZip(zipBytes, {
            archiveStore,
            lineageStore: createStore(),
        });

        expect(archiveStore.images.get('image-1')?.actualParameters).toEqual(actualParameters);
        expect(archiveStore.images.get('image-2')?.actualParameters).toBeUndefined();
    });

    it.each(['none', 'grayscale(100%)', 'sepia(100%)', 'blur(5px)', undefined])('round-trips layered assets with composition filter %s', async (filter) => {
        const sourceLineage = createStore();
        const sourceImages = [createLayeredImage()];
        const adjustments = filter === undefined ? undefined : { brightness: 120, contrast: 90, saturation: 150, filter };
        sourceImages[0].layerStack!.adjustments = adjustments;
        const zipBytes = await buildArchiveZip(sourceImages, { lineageStore: sourceLineage });
        const archiveStore = new InMemoryArchiveStore();

        const summary = await importArchiveZip(zipBytes, {
            archiveStore,
            lineageStore: createStore(),
        });

        expect(summary.missingAssetFiles).toEqual([]);
        const imported = archiveStore.images.get('layered-image');
        expect(imported?.layerStack?.adjustments).toEqual(adjustments);
        expect(imported?.layerStack?.layers.map((layer) => [layer.id, isRasterLayer(layer) && layer.assetUrl])).toEqual([
            ['base', blackPixel],
            ['upload', whitePixel],
        ]);
    });

    it('rejects a non-string composition filter before importing any images or lineage', async () => {
        const sourceLineage = createStore();
        await seedLineage(sourceLineage);
        const zip = await JSZip.loadAsync(await buildArchiveZip([createImages()[0]!, createLayeredImage()], {
            lineageStore: sourceLineage,
        }));
        const manifest = JSON.parse(await zip.file('archive-manifest.json')!.async('text')) as {
            images: Array<{ layerStack?: { adjustments: unknown } }>;
        };
        manifest.images[1].layerStack!.adjustments = {
            brightness: 100, contrast: 100, saturation: 100, filter: ['none'],
        };
        zip.file('archive-manifest.json', JSON.stringify(manifest));
        const archiveStore = new InMemoryArchiveStore();
        const lineageStore = createStore();

        await expect(importArchiveZip(await zip.generateAsync({ type: 'uint8array' }), {
            archiveStore, lineageStore,
        })).rejects.toThrow('Invalid composition adjustments');
        expect(archiveStore.images.size).toBe(0);
        await expect(lineageStore.getByArchiveImageId('image-1')).resolves.toEqual([]);
    });

    it('skips incomplete conflicting images and their incoming lineage', async () => {
        const original = createLayeredImage();
        const archiveStore = new InMemoryArchiveStore();
        await archiveStore.save(original);
        const lineageStore = createStore();
        const step = await lineageStore.save({ id: 'existing-step', archiveImageId: original.id,
            stepType: 'generation', parentStepId: null, timestamp: original.timestamp, metadata: { prompt: original.prompt } });
        const zip = await JSZip.loadAsync(await buildArchiveZip([{ ...original, prompt: 'replacement' }], {
            lineageStore: { getByArchiveImageId: async () => [{ ...step, metadata: { prompt: 'replacement' } }],
                getById: async () => null },
        }));
        zip.remove('aura-layered-image-layer-upload.png');
        const summary = await importArchiveZip(await zip.generateAsync({ type: 'uint8array' }), {
            archiveStore, lineageStore,
        });
        expect(summary.missingAssetFiles).toEqual(['aura-layered-image-layer-upload.png']);
        expect(archiveStore.images.get(original.id)).toEqual(original);
        await expect(lineageStore.getByArchiveImageId(original.id)).resolves.toEqual([step]);
        expect(summary.importedImageIds).toEqual([]);
        expect(summary.importedStepIds).toEqual([]);
    });

    it('reports missing layer assets without rejecting old archive imports', async () => {
        const zipBytes = await buildArchiveZip([createLayeredImage()], { lineageStore: createStore() });
        const zip = await JSZip.loadAsync(zipBytes);
        zip.remove('aura-layered-image-layer-upload.png');
        const archiveStore = new InMemoryArchiveStore();

        const summary = await importArchiveZip(await zip.generateAsync({ type: 'uint8array' }), {
            archiveStore,
            lineageStore: createStore(),
        });

        expect(summary.missingAssetFiles).toEqual(['aura-layered-image-layer-upload.png']);
        expect(archiveStore.images.get('layered-image')?.layerStack?.layers.map((layer) => layer.id)).toEqual(['base']);
    });

    it('reports broken parent references during import instead of dropping them', async () => {
        const zip = new JSZip();
        zip.file('aura-image-1.png', Uint8Array.from([105, 109, 103]));
        zip.file('archive-manifest.json', JSON.stringify({
            version: 1,
            images: [
                {
                    id: 'image-1',
                    prompt: 'broken import',
                    quality: 'high',
                    aspectRatio: '1024x1024',
                    background: 'transparent',
                    timestamp: '2026-04-04T09:00:00.000Z',
                    imageFileName: 'aura-image-1.png',
                    references: [],
                },
            ],
        }));
        zip.file('lineage-manifest.json', JSON.stringify({
            version: 1,
            steps: [
                {
                    id: 'step-1',
                    archiveImageId: 'image-1',
                    parentStepId: 'missing-parent',
                    stepType: 'save-as-copy',
                    timestamp: '2026-04-04T09:00:00.000Z',
                    metadata: {},
                },
            ],
        }));

        const importedLineage = createStore();
        const summary = await importArchiveZip(await zip.generateAsync({ type: 'uint8array' }), {
            archiveStore: new InMemoryArchiveStore(),
            lineageStore: importedLineage,
        });

        expect(summary.brokenParentReferences).toEqual([
            { stepId: 'step-1', parentStepId: 'missing-parent' },
        ]);
        expect(summary.importedStepIds).toEqual(['step-1']);
        await expect(importedLineage.getByArchiveImageId('image-1')).resolves.toEqual([
            expect.objectContaining({ id: 'step-1', parentStepId: 'missing-parent' }),
        ]);
    });

    it('rejects malformed layer stack entries through the shared manifest parser', async () => {
        const zip = new JSZip();
        zip.file('aura-layered-image.png', Uint8Array.from([105, 109, 103]));
        zip.file('archive-manifest.json', JSON.stringify({
            version: 1,
            images: [
                {
                    id: 'layered-image',
                    prompt: 'broken layered import',
                    quality: 'high',
                    aspectRatio: '1024x1024',
                    background: 'transparent',
                    timestamp: '2026-04-04T12:00:00.000Z',
                    imageFileName: 'aura-layered-image.png',
                    references: [],
                    layerStack: {
                        canvasWidth: 1024,
                        canvasHeight: 1024,
                        layers: [
                            {
                                id: 'base',
                                name: 'Base',
                                kind: 'base',
                                assetFileName: 'aura-layered-image-layer-base.png',
                                x: 0,
                                y: 0,
                                height: 1024,
                                rotation: 0,
                                opacity: 1,
                                blendMode: 'normal',
                                visible: true,
                                locked: true,
                            },
                        ],
                    },
                },
            ],
        }));

        await expect(importArchiveZip(await zip.generateAsync({ type: 'uint8array' }), {
            archiveStore: new InMemoryArchiveStore(),
            lineageStore: createStore(),
        })).rejects.toThrow('Invalid layer width');
    });
});

function createStore(): LineageStore {
    return createLineageStore({ metadata: new InMemoryLineageMetadataPort() });
}

function createLayeredImage(): ArchiveImage {
    return {
        id: 'layered-image',
        url: 'data:image/png;base64,aaaa',
        prompt: 'layered',
        quality: 'high',
        aspectRatio: '1024x1024',
        background: 'transparent',
        timestamp: '2026-04-04T12:00:00.000Z',
        width: 1024,
        height: 1024,
        references: [],
        layerStack: {
            canvasWidth: 1024,
            canvasHeight: 1024,
            layers: [
                {
                    id: 'base',
                    name: 'Base',
                    kind: 'base',
                    assetUrl: blackPixel,
                    x: 0,
                    y: 0,
                    width: 1024,
                    height: 1024,
                    rotation: 0,
                    opacity: 1,
                    blendMode: 'normal',
                    visible: true,
                    locked: true,
                },
                {
                    id: 'upload',
                    name: 'Upload',
                    kind: 'uploaded',
                    assetUrl: whitePixel,
                    x: 200,
                    y: 200,
                    width: 400,
                    height: 400,
                    rotation: 0,
                    opacity: 0.7,
                    blendMode: 'normal',
                    visible: true,
                    locked: false,
                },
            ],
        },
    };
}

function createImages(): ArchiveImage[] {
    return [
        {
            id: 'image-1',
            url: 'data:image/png;base64,aaaa',
            prompt: 'glass city at dawn',
            quality: 'high',
            aspectRatio: '1024x1024',
            background: 'transparent',
            timestamp: '2026-04-04T09:00:00.000Z',
            model: OPENAI_IMAGE_MODEL,
            width: 1024,
            height: 1024,
            references: ['data:image/png;base64,ref1'],
        },
        {
            id: 'image-2',
            url: 'data:image/png;base64,bbbb',
            prompt: 'glass city with neon reflections',
            quality: 'high',
            aspectRatio: '1024x1024',
            background: 'transparent',
            timestamp: '2026-04-04T10:00:00.000Z',
            model: OPENAI_IMAGE_MODEL,
            width: 1024,
            height: 1024,
            references: [],
        },
        {
            id: 'image-3',
            url: 'data:image/png;base64,cccc',
            prompt: 'glass city alternate branch',
            quality: 'high',
            aspectRatio: '1024x1024',
            background: 'transparent',
            timestamp: '2026-04-04T11:00:00.000Z',
            model: OPENAI_IMAGE_MODEL,
            width: 1024,
            height: 1024,
            references: [],
        },
    ];
}

function createTypedGenerateMetadata() {
    return {
        prompt: 'glass city at dawn',
        model: OPENAI_IMAGE_MODEL,
        imageModel: {
            slug: OPENAI_IMAGE_MODEL,
            controls: {
                quality: 'high',
                size: '1024x1024',
                background: 'transparent',
            },
        },
        dimensions: {
            width: 1024,
            height: 1024,
        },
        quality: 'high',
        aspectRatio: '1024x1024',
        background: 'transparent',
        width: 1024,
        height: 1024,
        imageSize: null,
        style: 'none',
        lighting: 'none',
        palette: 'none',
        sourceArchiveImageId: 'source-image',
        referenceImages: {
            count: 1,
            ids: ['image-1:reference:0'],
        },
        referenceCount: 1,
        referenceIds: ['image-1:reference:0'],
    };
}

function createTypedEditorMetadata(): EditorLineageMetadata & {
    aiEdit: NonNullable<EditorLineageMetadata['aiEdit']> & {
        transformMask?: EditorLineageTransformMaskAsset;
    };
} {
    return {
        sourceImage: {
            archiveImageId: 'image-1',
        },
        outputImage: {
            archiveImageId: 'image-1',
        },
        save: {
            overwrite: true,
            copy: false,
        },
        editorAdjustment: {
            brightness: 110,
            contrast: 100,
            saturation: 120,
            filter: 'none',
        },
        aiEdit: {
            prompt: 'add neon reflections',
            imageModel: {
                slug: OPENAI_IMAGE_MODEL,
            },
            referenceImages: {
                count: 1,
            },
            transformTarget: {
                mode: 'selected-layers',
                layerCount: 1,
                includesBaseLayer: false,
            },
        },
        layers: {
            layered: true,
            count: 3,
            visibleCount: 2,
            aiResultLayer: {
                id: 'ai-layer',
                name: 'AI result',
            },
        },
        sourceArchiveImageId: 'image-1',
        outputArchiveImageId: 'image-1',
        overwrite: true,
        editPrompt: 'add neon reflections',
        model: OPENAI_IMAGE_MODEL,
        referenceCount: 1,
        editorAdjustments: {
            brightness: 110,
            contrast: 100,
            saturation: 120,
            filter: 'none',
        },
        isLayered: true,
        layerCount: 3,
        visibleLayerCount: 2,
        targetMode: 'selected-layers',
        targetLayerCount: 1,
        targetIncludesBaseLayer: false,
        aiResultLayerId: 'ai-layer',
        aiResultLayerName: 'AI result',
    };
}

function createTypedAutopilotMetadata() {
    return {
        goal: {
            text: 'make the result moodier',
        },
        iteration: {
            number: 1,
        },
        evaluation: {
            score: 86,
            feedback: ['needs stronger contrast'],
        },
        replayImage: {
            dataUrl: 'data:image/png;base64,auto',
        },
        run: {
            label: 'Autopilot Run · make the result moodier',
        },
        reasoningModel: {
            slug: OPENAI_RESPONSES_MODEL,
        },
        imageModel: {
            slug: OPENAI_IMAGE_MODEL,
            controls: {
                quality: 'high',
                size: '1024x1024',
                background: 'transparent',
            },
        },
        dimensions: {
            width: 1024,
            height: 1024,
        },
        prompt: 'glass city at dawn',
        model: OPENAI_IMAGE_MODEL,
        quality: 'high',
        aspectRatio: '1024x1024',
        background: 'transparent',
        width: 1024,
        height: 1024,
        imageSize: null,
        style: 'none',
        lighting: 'none',
        palette: 'none',
        goalText: 'make the result moodier',
        iterationNumber: 1,
        evaluatorScore: 86,
        evaluatorFeedback: ['needs stronger contrast'],
        outputImageDataUrl: 'data:image/png;base64,auto',
        runLabel: 'Autopilot Run · make the result moodier',
    };
}

async function seedLineage(lineage: LineageStore) {
    await lineage.save({
        id: 'step-1',
        archiveImageId: 'image-1',
        parentStepId: null,
        stepType: 'generation',
        timestamp: '2026-04-04T09:00:00.000Z',
        metadata: { prompt: 'glass city at dawn' },
    });
    await lineage.save({
        id: 'step-2',
        archiveImageId: 'image-1',
        parentStepId: 'step-1',
        stepType: 'overwrite',
        timestamp: '2026-04-04T09:30:00.000Z',
        metadata: { editorAdjustments: { brightness: 110, contrast: 100, saturation: 100, filter: 'none' } },
    });
    await lineage.save({
        id: 'step-3',
        archiveImageId: 'image-2',
        parentStepId: 'step-2',
        stepType: 'ai-edit',
        timestamp: '2026-04-04T10:00:00.000Z',
        metadata: { editPrompt: 'add neon reflections' },
    });
    await lineage.save({
        id: 'step-4',
        archiveImageId: 'image-3',
        parentStepId: 'step-2',
        stepType: 'save-as-copy',
        timestamp: '2026-04-04T11:00:00.000Z',
        metadata: { editorAdjustments: { brightness: 100, contrast: 120, saturation: 100, filter: 'none' } },
    });
}

function compareSteps(left: LineageStep, right: LineageStep) {
    return left.timestamp.localeCompare(right.timestamp) || left.id.localeCompare(right.id);
}
