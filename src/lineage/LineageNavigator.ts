import type { ArchiveImage } from '../db/types';
import type { GenerateSessionStore } from '../generate-session/GenerateSession';
import { dataURLtoFile } from '../utils/file';
import type { LineageStep, LineageStore } from './LineageStore';
import { buildEditorReplay, buildGenerateReplay, isEditorReplayable, isGenerateReplayable, type EditorReplay } from './replayLineageStep';
import { parseLocalRunInputAssets, readExactReferenceDataUrls } from './localRunInputs';

export type ReplayIntoGenerateOutcome =
    | { status: 'replayed' }
    | { status: 'unavailable'; reason: string };

export type ReplayIntoEditorOutcome =
    | { status: 'replayed'; image: ArchiveImage; replay: EditorReplay }
    | { status: 'unavailable'; reason: string };

export type ForkOutcome =
    | { status: 'forked'; destination: 'generate' }
    | { status: 'forked'; destination: 'editor'; image: ArchiveImage }
    | { status: 'unavailable'; reason: string };

export interface LineageNavigator {
    replayIntoGenerate(stepId: string): Promise<ReplayIntoGenerateOutcome>;
    replayIntoEditor(stepId: string): Promise<ReplayIntoEditorOutcome>;
    fork(stepId: string): Promise<ForkOutcome>;
}

export interface LineageNavigatorDeps {
    lineageStore: Pick<LineageStore, 'getById'> & Partial<Pick<LineageStore, 'getByArchiveImageId'>>;
    sessionStore: Pick<GenerateSessionStore, 'transfer'>;
    findImage: (archiveImageId: string) => Promise<ArchiveImage | null> | ArchiveImage | null;
}

export function createLineageNavigator(deps: LineageNavigatorDeps): LineageNavigator {
    const { lineageStore, sessionStore, findImage } = deps;

    return {
        async replayIntoGenerate(stepId) {
            const step = await lineageStore.getById(stepId);
            if (!step || !isGenerateReplayable(step)) {
                return { status: 'unavailable', reason: 'This step cannot be replayed into Generate' };
            }

            const image = await findImage(step.archiveImageId);
            const references = await replayReferences(step, image, lineageStore);
            if (!references) {
                return { status: 'unavailable', reason: 'The reference inputs for this step are unavailable. Your Generate session is unchanged.' };
            }
            const replay = buildGenerateReplay(image, step);
            await sessionStore.transfer({ ...replay, references });

            return { status: 'replayed' };
        },

        async replayIntoEditor(stepId) {
            const step = await lineageStore.getById(stepId);
            if (!step || !isEditorReplayable(step)) {
                return { status: 'unavailable', reason: 'This step cannot be replayed into Editor' };
            }

            const image = await findImage(step.archiveImageId);
            if (!image) {
                return { status: 'unavailable', reason: 'Selected step image is missing from the local archive' };
            }

            const replay = buildEditorReplay(step);
            if (!replay) {
                return { status: 'unavailable', reason: 'The saved image inputs for this local edit are unavailable' };
            }

            return { status: 'replayed', image, replay };
        },

        async fork(stepId) {
            const step = await lineageStore.getById(stepId);
            if (!step) {
                return { status: 'unavailable', reason: 'Selected lineage step no longer exists' };
            }

            if (isGenerateReplayable(step)) {
                return { status: 'forked', destination: 'generate' };
            }
            const image = await findImage(step.archiveImageId);
            return image
                ? { status: 'forked', destination: 'editor', image }
                : { status: 'unavailable', reason: 'Selected step image is missing from the local archive' };
        },
    };
}

async function replayReferences(
    step: LineageStep,
    image: ArchiveImage | null,
    store: LineageNavigatorDeps['lineageStore'],
): Promise<string[] | null> {
    const { referenceImages, localRunInputs } = step.metadata;
    const count = referenceImages && typeof referenceImages === 'object' && 'count' in referenceImages
        ? referenceImages.count
        : step.metadata.referenceCount;
    if (count === 0) return [];

    let references: unknown;
    if (localRunInputs !== undefined) {
        const inputs = parseLocalRunInputAssets(localRunInputs);
        references = inputs?.kind === 'generation' ? readExactReferenceDataUrls(inputs) : null;
    } else if (step.stepType === 'autopilot-iteration') {
        references = step.metadata.references;
    } else if (step.stepType === 'generation' && image && count === undefined) {
        return [];
    } else {
        // Legacy reference IDs point into the mutable archive. Only trust an unedited original.
        if (step.stepType !== 'reference-generation' || step.parentStepId || step.metadata.sourceArchiveImageId
            || !image?.references?.length || image.references.length !== count || image.timestamp !== step.timestamp) return null;
        const history = await store.getByArchiveImageId?.(step.archiveImageId);
        if (history?.length !== 1 || history[0].id !== step.id) return null;
        references = image.references;
    }

    if (!Array.isArray(references) || !references.every(reference => typeof reference === 'string')) return null;
    if (count !== undefined && references.length !== count) return null;
    if (step.stepType === 'reference-generation' && !references.length) return null;
    try {
        references.forEach(reference => dataURLtoFile(reference, 'reference.png'));
    } catch {
        return null;
    }
    return references;
}
