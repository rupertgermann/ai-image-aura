import { describe, expect, it, vi } from 'vitest';
import type { ApiCostLedger, ArchiveLayerStack } from '../db/types';
import type { EditImageInput } from '../image-workflow/ImageWorkflow';
import { OPENAI_IMAGE_MODEL } from '../utils/openaiModels';
import type { AiTransformRenderer } from './aiTransform';
import type { EditorAdjustments, EditorDraft } from './layers';
import { pushHistory, redoHistory, undoHistory, updateLayer } from './layers';
import { buildEditorSaveContext, runEditorAiTransform } from './useEditorController';

vi.mock(import('./transformMask'), async (importOriginal) => ({
    ...await importOriginal(),
    maskTransformResult: async () => 'data:image/png;base64,clipped-result',
}));

const adjustments: EditorAdjustments = {
    brightness: 100,
    contrast: 100,
    saturation: 100,
    filter: 'none',
};

describe('Editor controller AI transform flow', () => {
    it('runs an end-to-end selected-layer transform and builds save-after-transform provenance', async () => {
        const draft = {
            ...createDraft(createLayerStack(), ['layer-1']),
            references: ['data:image/png;base64,reference'],
        };
        const costLedger = createCostLedger('ai-edit', 0.04866);
        const referenceImages = [
            new File(['reference'], 'reference.png', { type: 'image/png' }),
        ];
        const render = createRecordingRenderer();
        const editImage = vi.fn(async (input: EditImageInput) => {
            void input;
            return {
                imageUrl: 'data:image/png;base64,ai-result',
                costLedger,
            };
        });
        const maskImage = new File(['mask'], 'mask.png', { type: 'image/png' });

        const result = await runEditorAiTransform({
            imageCredential: 'sk-test',
            model: OPENAI_IMAGE_MODEL,
            prompt: '  replace the jacket  ',
            draft,
            adjustments,
            referenceImages,
            makeId: () => 'ai-layer',
            editImage,
            render,
            maskImage,
        });

        expect(render).toHaveBeenCalledTimes(2);
        expect(editImage).toHaveBeenCalledWith(expect.objectContaining({
            credential: 'sk-test',
            model: OPENAI_IMAGE_MODEL,
            prompt: 'replace the jacket',
            sourceImage: expect.any(Blob),
            sourceDimensions: { width: 200, height: 220 },
            compositionContextImage: expect.any(File),
            referenceImages,
            maskImage,
            quality: 'medium',
        }));
        expect(result.layerStack.layers.map((layer) => [layer.id, layer.visible])).toEqual([
            ['base', true],
            ['layer-1', true],
            ['ai-layer', true],
            ['layer-2', true],
        ]);
        expect(result.layerStack.layers.find((layer) => layer.id === 'ai-layer')).toMatchObject({
            kind: 'ai-result',
            assetUrl: 'data:image/png;base64,clipped-result',
        });

        const context = buildEditorSaveContext({
            isCopy: false,
            draft: result,
        });

        expect(context).toEqual(expect.objectContaining({
            isCopy: false,
            aiEditPrompt: 'replace the jacket',
            aiEditModel: OPENAI_IMAGE_MODEL,
            transformMask: {
                assetId: null,
                dataUrl: 'data:image/png;base64,bWFzaw==',
                mimeType: 'image/png',
                targetLayerIds: ['layer-1'],
            },
            targetMode: 'selected-layers',
            targetLayerCount: 1,
            targetIncludesBaseLayer: false,
            aiResultLayerId: 'ai-layer',
            aiResultLayerName: 'AI result',
            costLedger,
        }));
        expect(context.layerStack?.layers.map((layer) => [layer.id, layer.visible])).toEqual([
            ['base', true],
            ['layer-1', true],
            ['ai-layer', true],
            ['layer-2', true],
        ]);
    });

    it('drops stale save provenance after undoing the AI result layer', async () => {
        const draft = createDraft(createLayerStack(), ['layer-1']);
        const result = await runTransform(draft);
        const history = pushHistory({ past: [], present: draft, future: [] }, result);
        const undone = undoHistory(history);

        const context = buildEditorSaveContext({
            isCopy: false,
            draft: undone.present,
        });

        expect(context.aiEditPrompt).toBeUndefined();
        expect(context.aiEditModel).toBeUndefined();
        expect(context.targetMode).toBeUndefined();
        expect(context.aiResultLayerId).toBeUndefined();
        expect(context.layerStack?.layers.map((layer) => layer.id)).toEqual(['base', 'layer-1', 'layer-2']);
    });

    it('restores save provenance after redoing the AI result layer', async () => {
        const draft = createDraft(createLayerStack(), ['layer-1']);
        const result = await runTransform(draft);
        const history = pushHistory({ past: [], present: draft, future: [] }, result);
        const redone = redoHistory(undoHistory(history));

        const context = buildEditorSaveContext({
            isCopy: false,
            draft: redone.present,
        });

        expect(context).toEqual(expect.objectContaining({
            aiEditPrompt: 'replace the jacket',
            aiEditModel: OPENAI_IMAGE_MODEL,
            targetMode: 'selected-layers',
            targetLayerCount: 1,
            targetIncludesBaseLayer: false,
            aiResultLayerId: 'ai-layer',
            aiResultLayerName: 'AI result',
        }));
    });

    it('uses the present editor draft for layered save metadata after manual layer changes', async () => {
        const result = await runTransform(createDraft(createLayerStack(), ['layer-1']));
        const renamedLayerStack = updateLayer(result.layerStack, 'ai-layer', { name: 'Retouched jacket' });
        const changedDraft = {
            ...result,
            layerStack: renamedLayerStack,
        };

        const context = buildEditorSaveContext({
            isCopy: true,
            draft: changedDraft,
        });

        expect(context.aiResultLayerName).toBe('Retouched jacket');
        expect(context.layerStack?.layers.find((layer) => layer.id === 'ai-layer')?.name).toBe('Retouched jacket');
    });
});

async function runTransform(draft: EditorDraft) {
    return runEditorAiTransform({
        imageCredential: 'sk-test',
        model: OPENAI_IMAGE_MODEL,
        prompt: 'replace the jacket',
        draft,
        adjustments,
        referenceImages: [],
        makeId: () => 'ai-layer',
        editImage: vi.fn(async () => ({ imageUrl: 'data:image/png;base64,ai-result' })),
        render: createRecordingRenderer(),
    });
}

function createCostLedger(id: string, amountUsd: number): ApiCostLedger {
    return {
        version: 1,
        currency: 'USD',
        items: [{
            id,
            kind: 'image-edit',
            operation: 'image-edit',
            provider: 'openai',
            model: OPENAI_IMAGE_MODEL,
            label: 'AI edit',
            status: 'calculated',
            currency: 'USD',
            amountUsd,
        }],
    };
}

function createRecordingRenderer() {
    return vi.fn<AiTransformRenderer>(async (layerStack) =>
        new Blob([layerStack.layers.map((layer) => layer.id).join(',')], { type: 'image/png' }),
    );
}

function createDraft(layerStack: ArchiveLayerStack, selectedLayerIds: string[]): EditorDraft {
    return {
        layerStack,
        adjustments,
        references: [],
        selectedLayerIds,
        primarySelectedLayerId: selectedLayerIds[0] ?? null,
    };
}

function createLayerStack(): ArchiveLayerStack {
    return {
        canvasWidth: 1000,
        canvasHeight: 800,
        layers: [
            {
                id: 'base',
                name: 'Base',
                kind: 'base',
                assetUrl: 'data:image/png;base64,base',
                x: 0,
                y: 0,
                width: 1000,
                height: 800,
                rotation: 0,
                opacity: 1,
                blendMode: 'normal',
                visible: true,
                locked: true,
            },
            {
                id: 'layer-1',
                name: 'Layer 1',
                kind: 'uploaded',
                assetUrl: 'data:image/png;base64,one',
                x: 100,
                y: 120,
                width: 200,
                height: 220,
                rotation: 0,
                opacity: 1,
                blendMode: 'normal',
                visible: true,
                locked: false,
            },
            {
                id: 'layer-2',
                name: 'Layer 2',
                kind: 'uploaded',
                assetUrl: 'data:image/png;base64,two',
                x: 450,
                y: 260,
                width: 100,
                height: 160,
                rotation: 0,
                opacity: 0.8,
                blendMode: 'normal',
                visible: true,
                locked: false,
            },
        ],
    };
}
