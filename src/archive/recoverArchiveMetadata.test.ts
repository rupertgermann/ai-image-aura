import { describe, expect, it } from 'vitest';
import type { LineageStep } from '../lineage/types';
import { OPENAI_IMAGE_MODEL, OPENAI_SUNBURST_IMAGE_MODEL, OPENAI_RESPONSES_MODEL } from '../utils/openaiModels';
import { recoverArchiveMetadataFromManifests } from './recoverArchiveMetadata';

describe('recoverArchiveMetadataFromManifests', () => {
    it.each(['gpt-image-2', OPENAI_IMAGE_MODEL, OPENAI_SUNBURST_IMAGE_MODEL])('recovers stored %s and historical reasoning metadata unchanged', async (model) => {
        const metadata = new InMemoryMetadata();
        const blobs = new InMemoryBlobs([['img_stored', 'data:image/png;base64,AA']]);
        const lineage = new InMemoryLineage();
        const image = { id: 'stored', prompt: 'saved prompt', model, quality: 'high',
            aspectRatio: '1024x1536', background: 'transparent', timestamp: '2026-04-04',
            imageFileName: 'stored.png', references: [],
        };
        const step = { id: 'stored-step', archiveImageId: 'stored', parentStepId: null,
            stepType: 'autopilot-iteration', timestamp: image.timestamp, metadata: {
                imageModel: { slug: model, controls: { quality: 'high', size: '1024x1536', background: 'transparent' } },
                reasoningModel: { slug: 'gpt-5.4' },
            },
        };
        await expect(recoverArchiveMetadataFromManifests({ version: 1, images: [image] }, {
            version: 1, steps: [step],
        }, { metadata, blobs, lineage })).resolves.toEqual({
            restoredImages: 1, skippedMissingImageBlobs: [], restoredLineageSteps: 1,
            conflictingImageIds: [], conflictingStepIds: [],
        });
        expect(metadata.records.get('stored')).toMatchObject({ model, quality: 'high', aspectRatio: '1024x1536', background: 'transparent' });
        expect(lineage.steps.get('stored-step')?.metadata).toEqual(step.metadata);
    });

    it.each(['none', 'grayscale(100%)', 'sepia(100%)', 'blur(5px)', undefined, null])('recovers composition filter %s with archive and lineage metadata', async (filter) => {
        const metadata = new InMemoryMetadata();
        const blobs = new InMemoryBlobs([
            ['img_image-1', 'data:image/png;base64,image'],
            ['ref_image-1_0', 'data:image/png;base64,reference'],
        ]);
        const lineage = new InMemoryLineage();
        const generateMetadata = createTypedGenerateMetadata();
        const editorMetadata = createTypedEditorMetadata();
        const autopilotMetadata = createTypedAutopilotMetadata();
        const adjustments = filter == null ? filter : { brightness: 120, contrast: 90, saturation: 150, filter };
        const actualParameters = {
            revisedPrompt: 'refined prompt',
            size: '1536x1024',
            quality: 'high',
            elapsedMs: 930,
        };

        const summary = await recoverArchiveMetadataFromManifests({
            version: 1,
            images: [
                {
                    id: 'image-1',
                    prompt: 'original prompt',
                    quality: 'medium',
                    aspectRatio: '1536x1024',
                    background: 'auto',
                    timestamp: '2026-05-30T16:10:56.590Z',
                    model: 'gpt-image-2',
                    width: 1536,
                    height: 1024,
                    style: 'none',
                    lighting: 'none',
                    palette: 'none',
                    actualParameters,
                    imageFileName: 'aura-image-1.png',
                    references: [{ fileName: 'aura-image-1-reference-0.png' }],
                    layerStack: {
                        adjustments,
                        canvasWidth: 1536,
                        canvasHeight: 1024,
                        layers: [
                            {
                                id: 'base',
                                name: 'Base',
                                kind: 'base',
                                assetFileName: 'aura-image-1-layer-base.png',
                                x: 0,
                                y: 0,
                                width: 1536,
                                height: 1024,
                                rotation: 0,
                                opacity: 1,
                                visible: true,
                                locked: true,
                            },
                            {
                                id: 'upload',
                                name: 'Upload',
                                kind: 'uploaded',
                                assetFileName: 'aura-image-1-layer-upload.png',
                                x: 120,
                                y: 80,
                                width: 400,
                                height: 300,
                                rotation: 0,
                                opacity: 0.85,
                                visible: true,
                                locked: false,
                            },
                        ],
                    },
                },
                {
                    id: 'missing-image',
                    prompt: 'missing',
                    quality: 'low',
                    aspectRatio: '1024x1024',
                    background: 'auto',
                    timestamp: '2026-05-30T16:12:00.000Z',
                    imageFileName: 'aura-missing-image.png',
                    references: [],
                },
            ],
        }, {
            version: 1,
            steps: [
                {
                    id: 'step-1',
                    archiveImageId: 'image-1',
                    parentStepId: null,
                    stepType: 'generation',
                    timestamp: '2026-05-30T16:10:56.590Z',
                    metadata: generateMetadata,
                },
                {
                    id: 'step-2',
                    archiveImageId: 'image-1',
                    parentStepId: 'step-1',
                    stepType: 'ai-edit',
                    timestamp: '2026-05-30T16:11:56.590Z',
                    metadata: editorMetadata,
                },
                {
                    id: 'step-3',
                    archiveImageId: 'image-1',
                    parentStepId: 'step-2',
                    stepType: 'autopilot-iteration',
                    timestamp: '2026-05-30T16:12:56.590Z',
                    metadata: autopilotMetadata,
                },
            ],
        }, { metadata, blobs, lineage });

        expect(summary).toEqual({
            restoredImages: 1,
            skippedMissingImageBlobs: ['missing-image'],
            restoredLineageSteps: 3,
            conflictingImageIds: [],
            conflictingStepIds: [],
        });
        expect(metadata.records.get('image-1')).toEqual(expect.objectContaining({
            id: 'image-1',
            storedUrl: 'image-1',
            prompt: 'original prompt',
            quality: 'medium',
            aspectRatio: '1536x1024',
            referenceIds: [0],
            model: 'gpt-image-2',
            actualParameters,
            layerStack: expect.objectContaining({
                adjustments: adjustments ?? undefined,
                layers: [
                    expect.objectContaining({ id: 'base', assetUrl: '' }),
                    expect.objectContaining({ id: 'upload', assetUrl: '' }),
                ],
            }),
        }));
        expect(lineage.steps.get('step-1')).toEqual(expect.objectContaining({
            archiveImageId: 'image-1',
            stepType: 'generation',
            metadata: generateMetadata,
        }));
        expect(lineage.steps.get('step-2')).toEqual(expect.objectContaining({
            archiveImageId: 'image-1',
            stepType: 'ai-edit',
            metadata: editorMetadata,
        }));
        expect(lineage.steps.get('step-3')).toEqual(expect.objectContaining({
            archiveImageId: 'image-1',
            stepType: 'autopilot-iteration',
            metadata: autopilotMetadata,
        }));
    });

    it('rejects a non-string composition filter before recovering any metadata', async () => {
        const metadata = new InMemoryMetadata();
        const lineage = new InMemoryLineage();
        const image = {
            id: 'image-1', prompt: 'saved', quality: 'high', aspectRatio: '1024x1024',
            background: 'auto', timestamp: '2026-09-29', references: [],
        };
        await expect(recoverArchiveMetadataFromManifests({
            version: 1,
            images: [image, {
                ...image, id: 'malformed',
                layerStack: {
                    canvasWidth: 1024, canvasHeight: 1024, layers: [],
                    adjustments: { brightness: 100, contrast: 100, saturation: 100, filter: ['none'] },
                },
            }],
        }, {
            version: 1,
            steps: [{ id: 'step-1', archiveImageId: 'image-1', parentStepId: null,
                stepType: 'generation', timestamp: image.timestamp, metadata: {} }],
        }, {
            metadata, lineage,
            blobs: new InMemoryBlobs([['img_image-1', 'data:image/png;base64,image']]),
        })).rejects.toThrow('Invalid composition adjustments');
        expect(metadata.records.size).toBe(0);
        expect(lineage.steps.size).toBe(0);
    });

    it('rejects malformed layer stack entries through the shared manifest parser', async () => {
        await expect(recoverArchiveMetadataFromManifests({
            version: 1,
            images: [
                {
                    id: 'image-1',
                    prompt: 'broken',
                    quality: 'high',
                    aspectRatio: '1024x1024',
                    background: 'transparent',
                    timestamp: '2026-05-30T16:10:56.590Z',
                    imageFileName: 'aura-image-1.png',
                    references: [],
                    layerStack: {
                        canvasWidth: 1024,
                        canvasHeight: 1024,
                        layers: [
                            {
                                id: 'base',
                                name: 'Base',
                                kind: 'base',
                                assetFileName: 'aura-image-1-layer-base.png',
                                x: 0,
                                y: 0,
                                height: 1024,
                                rotation: 0,
                                opacity: 1,
                                visible: true,
                                locked: true,
                            },
                        ],
                    },
                },
            ],
        }, undefined, {
            metadata: new InMemoryMetadata(),
            blobs: new InMemoryBlobs([['img_image-1', 'data:image/png;base64,image']]),
            lineage: new InMemoryLineage(),
        })).rejects.toThrow('Invalid layer width');
    });

});

class InMemoryMetadata {
    readonly records = new Map<string, unknown>();

    async recover(record: { id: string }) {
        if (this.records.has(record.id)) return false;
        this.records.set(record.id, record);
        return true;
    }
}

class InMemoryBlobs {
    private readonly blobs: Map<string, string>;

    constructor(entries: Array<[string, string]>) {
        this.blobs = new Map(entries);
    }

    async load(key: string) {
        return this.blobs.get(key) ?? null;
    }
}

class InMemoryLineage {
    readonly steps = new Map<string, LineageStep>();

    async insertIfAbsent(step: LineageStep) {
        if (this.steps.has(step.id)) return false;
        this.steps.set(step.id, step);
        return true;
    }
}

function createTypedGenerateMetadata() {
    return {
        prompt: 'original prompt',
        model: OPENAI_IMAGE_MODEL,
        imageModel: {
            slug: OPENAI_IMAGE_MODEL,
            controls: {
                quality: 'medium',
                size: '1536x1024',
                background: 'auto',
            },
        },
        dimensions: {
            width: 1536,
            height: 1024,
        },
        quality: 'medium',
        aspectRatio: '1536x1024',
        background: 'auto',
        width: 1536,
        height: 1024,
        imageSize: null,
        style: 'none',
        lighting: 'none',
        palette: 'none',
        sourceArchiveImageId: null,
        referenceImages: {
            count: 1,
            ids: ['image-1:reference:0'],
        },
        referenceCount: 1,
        referenceIds: ['image-1:reference:0'],
    };
}

function createTypedEditorMetadata() {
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
            prompt: 'replace the sky',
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
        editPrompt: 'replace the sky',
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
                quality: 'medium',
                size: '1536x1024',
                background: 'auto',
            },
        },
        dimensions: {
            width: 1536,
            height: 1024,
        },
        prompt: 'original prompt',
        model: OPENAI_IMAGE_MODEL,
        quality: 'medium',
        aspectRatio: '1536x1024',
        background: 'auto',
        width: 1536,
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
