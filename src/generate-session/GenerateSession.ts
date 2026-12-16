import { useEffect, useEffectEvent, useState } from 'react';
import type { ActualImageParameters, ApiCostLedger, ArchiveImage } from '../db/types';
import { parseActualImageParameters } from '../db/actualImageParameters';
import type { LineageStore } from '../lineage/LineageStore';
import { readLineageImageModel } from '../lineage/generateLineageMetadata';
import { sanitizeApiCostLedger } from '../costs/apiCost';
import {
    buildImageModelArchiveFields,
    getDefaultImageModelControls,
    getImageModelDraftKey as resolveImageModelDraftKey,
    sanitizeArchiveImageModelControls,
    sanitizeImageModelControls,
    type GptImageControls,
    type ImageModelArchiveFields,
    type ImageModelSelection,
    type NanoBananaProControls,
    type QwenImage2_1Controls,
    type Flux2Klein4bControls,
    type NewLocalImageControls,
} from '../image-models/ImageModelControls';
import { parseLocalImageOptions, parseLocalImageReplay, type LocalImageOptions, type LocalImageReplay } from '../local-images/LocalImageRun';
import { parseLocalRunInputAssets, readExactReferenceDataUrls } from '../lineage/localRunInputs';
import { storage, type StorageProvider } from '../services/StorageService';
import {
    DEFAULT_IMAGE_MODEL,
    NANO_BANANA_PRO_IMAGE_MODEL,
    OPENAI_IMAGE_MODEL,
    OPENAI_SUNBURST_IMAGE_MODEL,
    QWEN_IMAGE_2_1_IMAGE_MODEL,
    FLUX_2_KLEIN_4B_IMAGE_MODEL,
    assertNever,
    isStoredImageModelSlug,
    isLocalImageModelSlug,
    isNewLocalImageModelSlug,
    sanitizeImageModel,
    type ImageModelSlug,
    type LocalImageModelSlug,
    type StoredImageModelSlug,
} from '../utils/openaiModels';

const GENERATE_DRAFT_KEY = 'aura_generate_draft';
const GENERATE_CURRENT_RESULT_KEY = 'generate_current_result';
const GENERATE_CURRENT_RESULT_REFERENCES_KEY = 'generate_current_result_references';
const GENERATE_CURRENT_BATCH_KEY = 'generate_current_batch';
const GENERATE_DRAFT_REFERENCES_KEY = 'generate_draft_references';
const GENERATE_TRANSFERRED_REFERENCES_KEY = 'generate_transferred_references';
const GENERATE_LINEAGE_SOURCE_KEY = 'generate_lineage_source';

const LEGACY_KEYS = {
    prompt: 'aura_generate_prompt',
    quality: 'aura_generate_quality',
    aspectRatio: 'aura_generate_aspect_ratio',
    background: 'aura_generate_background',
    style: 'aura_generate_style',
    lighting: 'aura_generate_lighting',
    palette: 'aura_generate_palette',
    isSaved: 'aura_generate_is_saved',
} as const;

export interface GenerateDraft {
    model: ImageModelSlug;
    prompt: string;
    style: string;
    lighting: string;
    palette: string;
    gptImage: GptImageControls;
    nanoBananaPro: NanoBananaProControls;
    qwenImage2_1: QwenImage2_1Controls;
    flux2Klein4b: Flux2Klein4bControls;
    localImage?: NewLocalImageControls;
    localOptions?: LocalImageOptions;
    localReplay?: LocalImageReplay;
    localFluxBoxes?: string;
    isSaved: boolean;
}

export type GenerateRunDraft = Omit<GenerateDraft, 'model'> & { model: StoredImageModelSlug };

export interface GenerateLineageSource {
    archiveImageId: string;
    stepId?: string | null;
}

export type GenerateResultSlot =
    | {
        slotIndex: number;
        status: 'success';
        imageUrl: string;
        isSaved: boolean;
        actualParameters?: ActualImageParameters;
        costLedger?: ApiCostLedger;
        archiveImageId?: string;
    }
    | {
        slotIndex: number;
        status: 'failed';
        error: string;
        actualParameters?: ActualImageParameters;
    };

export interface GenerateBatchSnapshot {
    results: GenerateResultSlot[];
    references: string[] | null;
    draftReferences?: string[];
    draft: GenerateRunDraft | null;
    lineageSource: GenerateLineageSource | null;
}

export interface GenerateSessionTransfer {
    draft: GenerateDraft;
    references: string[];
    lineageSource: GenerateLineageSource | null;
}

export interface GenerateSessionStore {
    transfer(input: GenerateSessionTransfer): Promise<void>;
    readDraft(): GenerateDraft;
    writeDraft(draft: GenerateDraft): void;
    transferFromArchive(image: ArchiveImage, lineageSource?: GenerateLineageSource | null, draftOverrides?: Partial<GenerateDraft>): Promise<void>;
    loadLineageSource(): GenerateLineageSource | null;
    saveLineageSource(source: GenerateLineageSource): void;
    clearLineageSource(): void;
    loadCurrentBatch(): Promise<GenerateBatchSnapshot | null>;
    saveCurrentBatch(batch: GenerateBatchSnapshot, update?: 'new' | 'saved-slots'): Promise<void>;
    saveDraftReferences(serialize: () => Promise<string[]>): Promise<void>;
    clearCurrentResult(): Promise<void>;
    consumeTransferredReferences(): Promise<string[]>;
}

interface CreateGenerateSessionStoreDeps {
    blobStorage?: StorageProvider;
    localStorage?: Storage;
}

export const DEFAULT_GENERATE_DRAFT: GenerateDraft = {
    model: DEFAULT_IMAGE_MODEL,
    prompt: '',
    style: 'none',
    lighting: 'none',
    palette: 'none',
    gptImage: getDefaultImageModelControls(OPENAI_IMAGE_MODEL),
    nanoBananaPro: getDefaultImageModelControls(NANO_BANANA_PRO_IMAGE_MODEL),
    qwenImage2_1: getDefaultImageModelControls(QWEN_IMAGE_2_1_IMAGE_MODEL),
    flux2Klein4b: getDefaultImageModelControls(FLUX_2_KLEIN_4B_IMAGE_MODEL),
    isSaved: false,
};

class LocalGenerateSessionStore implements GenerateSessionStore {
    private readonly blobStorage: StorageProvider;
    private readonly localStorage: Storage;
    private writeQueue: Promise<void> = Promise.resolve();

    constructor(blobStorage: StorageProvider, localStorage: Storage) {
        this.blobStorage = blobStorage;
        this.localStorage = localStorage;
    }

    readDraft(): GenerateDraft {
        const storedDraft = this.readJson<GenerateDraft>(GENERATE_DRAFT_KEY);
        if (storedDraft) {
            return sanitizeGenerateDraft(storedDraft);
        }

        return sanitizeGenerateDraft({
            prompt: this.readLegacyValue(LEGACY_KEYS.prompt, DEFAULT_GENERATE_DRAFT.prompt),
            quality: this.readLegacyValue(LEGACY_KEYS.quality, DEFAULT_GENERATE_DRAFT.gptImage.quality),
            aspectRatio: this.readLegacyValue(LEGACY_KEYS.aspectRatio, DEFAULT_GENERATE_DRAFT.gptImage.size),
            background: this.readLegacyValue(LEGACY_KEYS.background, DEFAULT_GENERATE_DRAFT.gptImage.background),
            style: this.readLegacyValue(LEGACY_KEYS.style, DEFAULT_GENERATE_DRAFT.style),
            lighting: this.readLegacyValue(LEGACY_KEYS.lighting, DEFAULT_GENERATE_DRAFT.lighting),
            palette: this.readLegacyValue(LEGACY_KEYS.palette, DEFAULT_GENERATE_DRAFT.palette),
            isSaved: this.readLegacyValue(LEGACY_KEYS.isSaved, DEFAULT_GENERATE_DRAFT.isSaved),
        });
    }

    writeDraft(draft: GenerateDraft): void {
        const nextDraft = sanitizeGenerateDraft(draft);
        this.localStorage.setItem(GENERATE_DRAFT_KEY, JSON.stringify(nextDraft));
        this.clearLegacyDraftKeys();
    }

    transferFromArchive(image: ArchiveImage, lineageSource: GenerateLineageSource | null = { archiveImageId: image.id }, draftOverrides: Partial<GenerateDraft> = {}): Promise<void> {
        const model = sanitizeImageModel(image.model);
        const localRun = image.actualParameters?.localRun;
        return this.transfer({
            draft: sanitizeGenerateDraft({
                ...DEFAULT_GENERATE_DRAFT,
                prompt: image.prompt,
                model,
                style: image.style || 'none',
                lighting: image.lighting || 'none',
                palette: image.palette || 'none',
                gptImage: sanitizeArchiveImageModelControls(OPENAI_IMAGE_MODEL, image),
                nanoBananaPro: sanitizeArchiveImageModelControls(NANO_BANANA_PRO_IMAGE_MODEL, image),
                qwenImage2_1: sanitizeArchiveImageModelControls(QWEN_IMAGE_2_1_IMAGE_MODEL, image),
                flux2Klein4b: sanitizeArchiveImageModelControls(FLUX_2_KLEIN_4B_IMAGE_MODEL, image),
                ...(isNewLocalImageModelSlug(model) ? { localImage: sanitizeArchiveImageModelControls(model, image) } : {}),
                ...(localRun && localRun.model === model ? {
                    prompt: localRun.originalPrompt,
                    localOptions: localRun.options,
                    localReplay: parseLocalImageReplay(localRun) ?? undefined,
                } : {}),
                isSaved: false,
                ...draftOverrides,
            }),
            references: image.references ?? [],
            lineageSource,
        });
    }

    transfer(input: GenerateSessionTransfer): Promise<void> {
        const snapshot = structuredClone(input);
        return this.enqueueWrite(() => this.performTransfer(snapshot));
    }

    private enqueueWrite(operation: () => Promise<void>): Promise<void> {
        const write = this.writeQueue.then(operation);
        this.writeQueue = write.catch(() => undefined);
        return write;
    }

    saveDraftReferences(serialize: () => Promise<string[]>): Promise<void> {
        return this.enqueueWrite(async () => {
            await this.blobStorage.save(GENERATE_DRAFT_REFERENCES_KEY, JSON.stringify(await serialize()));
        });
    }

    private async performTransfer({ draft, references, lineageSource }: GenerateSessionTransfer): Promise<void> {
        const localSnapshot = [GENERATE_DRAFT_KEY, GENERATE_LINEAGE_SOURCE_KEY, ...Object.values(LEGACY_KEYS)]
            .map((key) => ({ key, value: this.localStorage.getItem(key) }));
        const blobSnapshot = await Promise.all([
            GENERATE_CURRENT_BATCH_KEY, GENERATE_CURRENT_RESULT_KEY, GENERATE_DRAFT_REFERENCES_KEY,
            GENERATE_CURRENT_RESULT_REFERENCES_KEY, GENERATE_TRANSFERRED_REFERENCES_KEY,
        ].map(async (key) => ({ key, value: await this.blobStorage.load(key) })));

        try {
            if (references.length > 0) {
                await this.blobStorage.save(GENERATE_TRANSFERRED_REFERENCES_KEY, JSON.stringify(references));
            } else {
                await this.blobStorage.remove(GENERATE_TRANSFERRED_REFERENCES_KEY);
            }
            this.writeDraft(draft);
            if (lineageSource) {
                this.saveLineageSource(lineageSource);
            } else {
                this.clearLineageSource();
            }
            await this.removeCurrentResult();
        } catch (error) {
            const restorations = await Promise.allSettled([
                ...localSnapshot.map(async ({ key, value }) => {
                    if (value === null) this.localStorage.removeItem(key);
                    else this.localStorage.setItem(key, value);
                }),
                ...blobSnapshot.map(async ({ key, value }) => {
                    if (value === null) await this.blobStorage.remove(key);
                    else await this.blobStorage.save(key, value);
                }),
            ]);
            const failures = restorations.filter((result) => result.status === 'rejected');
            if (failures.length) {
                throw new AggregateError([error, ...failures.map((result) => result.reason)], 'Session transfer failed and some previous session data could not be restored');
            }
            throw error;
        }
    }

    loadLineageSource(): GenerateLineageSource | null {
        return this.readJson<GenerateLineageSource>(GENERATE_LINEAGE_SOURCE_KEY);
    }

    saveLineageSource(source: GenerateLineageSource): void {
        this.localStorage.setItem(GENERATE_LINEAGE_SOURCE_KEY, JSON.stringify(source));
    }

    clearLineageSource(): void {
        this.localStorage.removeItem(GENERATE_LINEAGE_SOURCE_KEY);
    }

    async loadCurrentBatch(): Promise<GenerateBatchSnapshot | null> {
        const storedBatch = await this.blobStorage.load(GENERATE_CURRENT_BATCH_KEY);
        const batch = (storedBatch && parseGenerateBatchSnapshot(storedBatch)) || await this.loadLegacyCurrentBatch();
        if (!batch) return null;
        const draftReferences = await this.loadReferences(GENERATE_DRAFT_REFERENCES_KEY);
        return draftReferences ? { ...batch, draftReferences } : batch;
    }

    saveCurrentBatch(batch: GenerateBatchSnapshot, update: 'new' | 'saved-slots' = 'new'): Promise<void> {
        const snapshot = sanitizeGenerateBatchSnapshot(batch);
        if (!snapshot) return this.clearCurrentResult();
        return this.enqueueWrite(async () => {
            await this.blobStorage.save(GENERATE_CURRENT_BATCH_KEY, JSON.stringify(snapshot));
            if (update === 'new') await this.blobStorage.remove(GENERATE_DRAFT_REFERENCES_KEY);
            await this.clearLegacyResult();
        });
    }

    clearCurrentResult(): Promise<void> {
        return this.enqueueWrite(() => this.removeCurrentResult());
    }

    private async removeCurrentResult(): Promise<void> {
        // Keep the batch authoritative until its legacy fallback is gone.
        await this.clearLegacyResult();
        await this.blobStorage.remove(GENERATE_DRAFT_REFERENCES_KEY);
        await this.blobStorage.remove(GENERATE_CURRENT_BATCH_KEY);
    }

    private async clearLegacyResult(): Promise<void> {
        await this.blobStorage.remove(GENERATE_CURRENT_RESULT_KEY);
        await this.blobStorage.remove(GENERATE_CURRENT_RESULT_REFERENCES_KEY);
    }

    async consumeTransferredReferences(): Promise<string[]> {
        const value = await this.blobStorage.load(GENERATE_TRANSFERRED_REFERENCES_KEY);
        await this.blobStorage.remove(GENERATE_TRANSFERRED_REFERENCES_KEY);

        if (!value) {
            return [];
        }

        try {
            const references = JSON.parse(value) as string[];
            return Array.isArray(references) ? references : [];
        } catch {
            return [];
        }
    }

    private readLegacyValue<T>(key: string, fallback: T): T {
        const rawValue = this.localStorage.getItem(key);
        if (!rawValue) {
            return fallback;
        }

        try {
            return JSON.parse(rawValue) as T;
        } catch {
            return rawValue as T;
        }
    }

    private readJson<T>(key: string): T | null {
        const rawValue = this.localStorage.getItem(key);
        if (!rawValue) {
            return null;
        }

        try {
            return JSON.parse(rawValue) as T;
        } catch {
            return null;
        }
    }

    private clearLegacyDraftKeys() {
        Object.values(LEGACY_KEYS).forEach((key) => this.localStorage.removeItem(key));
    }

    private async loadLegacyCurrentBatch(): Promise<GenerateBatchSnapshot | null> {
        const result = await this.blobStorage.load(GENERATE_CURRENT_RESULT_KEY);

        if (!result) {
            return null;
        }

        return {
            results: [{
                slotIndex: 0,
                status: 'success',
                imageUrl: result,
                isSaved: false,
            }],
            references: await this.loadReferences(GENERATE_CURRENT_RESULT_REFERENCES_KEY),
            draft: null,
            lineageSource: this.loadLineageSource(),
        };
    }

    private async loadReferences(key: string): Promise<string[] | null> {
        const value = await this.blobStorage.load(key);
        if (!value) {
            return null;
        }

        try {
            return sanitizeReferenceDataUrls(JSON.parse(value));
        } catch {
            return null;
        }
    }
}

export function createGenerateSessionStore(deps: CreateGenerateSessionStoreDeps = {}): GenerateSessionStore {
    return new LocalGenerateSessionStore(
        deps.blobStorage ?? storage,
        deps.localStorage ?? getDefaultLocalStorage(),
    );
}

export const generateSessionStore = createGenerateSessionStore();

export async function transferSimilarFromArchive(
    image: ArchiveImage,
    sessionStore: Pick<GenerateSessionStore, 'transferFromArchive'>,
    lineageStore: Pick<LineageStore, 'getByArchiveImageId' | 'getById'>,
): Promise<void> {
    if (image.model !== QWEN_IMAGE_2_1_IMAGE_MODEL && !isNewLocalImageModelSlug(image.model)) {
        await sessionStore.transferFromArchive(image);
        return;
    }

    const steps = await lineageStore.getByArchiveImageId(image.id);
    const visited = new Set<string>();
    let step = steps.at(-1) ?? null;
    while (step && !visited.has(step.id)) {
        visited.add(step.id);
        if (step.stepType === 'generation' || step.stepType === 'reference-generation') {
            const imageModel = readLineageImageModel(step.metadata);
            if (imageModel?.slug === QWEN_IMAGE_2_1_IMAGE_MODEL && imageModel.slug === image.model) {
                await sessionStore.transferFromArchive(image, undefined, { qwenImage2_1: imageModel.controls });
                return;
            } else if (imageModel && isNewLocalImageModelSlug(imageModel.slug) && imageModel.slug === image.model) {
                const assets = parseLocalRunInputAssets(step.metadata.localRunInputs);
                const references = assets?.kind === 'generation' ? readExactReferenceDataUrls(assets) : null;
                if (step.metadata.localRunInputs !== undefined && !references) {
                    throw new Error('The saved reference inputs for this local run are unavailable.');
                }
                await sessionStore.transferFromArchive(references ? { ...image, references } : image, undefined, {
                    localImage: {
                        ...sanitizeImageModelControls(imageModel.slug, imageModel.controls),
                        batchSize: 1,
                    },
                });
                return;
            }
        }
        step = step.parentStepId ? await lineageStore.getById(step.parentStepId) : null;
    }

    await sessionStore.transferFromArchive(image);
}

function getDefaultLocalStorage(): Storage {
    if (typeof window !== 'undefined') {
        return window.localStorage;
    }

    const values = new Map<string, string>();
    return {
        get length() {
            return values.size;
        },
        clear() {
            values.clear();
        },
        getItem(key: string) {
            return values.get(key) ?? null;
        },
        key(index: number) {
            return Array.from(values.keys())[index] ?? null;
        },
        removeItem(key: string) {
            values.delete(key);
        },
        setItem(key: string, value: string) {
            values.set(key, value);
        },
    };
}

export function useGenerateDraft(store: GenerateSessionStore = generateSessionStore) {
    const [draft, setDraft] = useState<GenerateDraft>(() => store.readDraft());
    const [draftSaveFailed, setDraftSaveFailed] = useState(false);

    const updateSaveWarning = useEffectEvent((failed: boolean) => {
        if (failed !== draftSaveFailed) setDraftSaveFailed(failed);
    });

    useEffect(() => {
        try {
            store.writeDraft(draft);
            updateSaveWarning(false);
        } catch {
            updateSaveWarning(true);
        }
    }, [draft, store]);

    return [draft, setDraft, draftSaveFailed] as const;
}

type DraftLike = Omit<Partial<GenerateDraft>, 'model'> & {
    model?: unknown;
    gptImage2?: unknown;
    quality?: unknown;
    aspectRatio?: unknown;
    background?: unknown;
};

export const sanitizeGenerateDraft = (draft: DraftLike): GenerateDraft => {
    const model = sanitizeImageModel(draft.model);
    const legacyGptImageControls = sanitizeImageModelControls(OPENAI_IMAGE_MODEL, {
        quality: draft.quality,
        size: draft.aspectRatio,
        background: draft.background,
    });
    const legacyNanoBananaProControls = sanitizeImageModelControls(NANO_BANANA_PRO_IMAGE_MODEL, {
        aspectRatio: draft.aspectRatio,
        imageSize: draft.quality,
    });

    return {
        model,
        prompt: typeof draft.prompt === 'string' ? draft.prompt : DEFAULT_GENERATE_DRAFT.prompt,
        style: typeof draft.style === 'string' ? draft.style : DEFAULT_GENERATE_DRAFT.style,
        lighting: typeof draft.lighting === 'string' ? draft.lighting : DEFAULT_GENERATE_DRAFT.lighting,
        palette: typeof draft.palette === 'string' ? draft.palette : DEFAULT_GENERATE_DRAFT.palette,
        gptImage: sanitizeImageModelControls(OPENAI_IMAGE_MODEL, draft.gptImage ?? draft.gptImage2, legacyGptImageControls),
        nanoBananaPro: sanitizeImageModelControls(NANO_BANANA_PRO_IMAGE_MODEL, draft.nanoBananaPro, legacyNanoBananaProControls),
        qwenImage2_1: sanitizeImageModelControls(QWEN_IMAGE_2_1_IMAGE_MODEL, draft.qwenImage2_1),
        flux2Klein4b: sanitizeImageModelControls(FLUX_2_KLEIN_4B_IMAGE_MODEL, draft.flux2Klein4b),
        ...(isLocalImageModelSlug(model) ? sanitizeLocalDraft(model, draft) : {}),
        isSaved: typeof draft.isSaved === 'boolean' ? draft.isSaved : DEFAULT_GENERATE_DRAFT.isSaved,
    };
};

function sanitizeLocalDraft(model: LocalImageModelSlug, draft: DraftLike) {
    const localOptions = parseLocalImageOptions(draft.localOptions);
    if (!isNewLocalImageModelSlug(model)) {
        return localOptions?.steps === undefined ? {} : { localOptions: { steps: localOptions.steps } };
    }
    const localReplay = parseLocalImageReplay(draft.localReplay);
    return {
        localImage: sanitizeImageModelControls(model, draft.localImage),
        ...(localOptions ? { localOptions } : {}),
        ...(localReplay ? { localReplay } : {}),
        ...(typeof draft.localFluxBoxes === 'string' ? { localFluxBoxes: draft.localFluxBoxes } : {}),
    };
}

export function getActiveGenerateModel(draft: GenerateDraft): ImageModelSelection {
    if (isNewLocalImageModelSlug(draft.model)) {
        return { model: draft.model, controls: sanitizeImageModelControls(draft.model, draft.localImage) };
    }
    switch (draft.model) {
        case OPENAI_IMAGE_MODEL:
        case OPENAI_SUNBURST_IMAGE_MODEL:
            return { model: draft.model, controls: { ...draft.gptImage } };
        case NANO_BANANA_PRO_IMAGE_MODEL:
            return { model: draft.model, controls: { ...draft.nanoBananaPro } };
        case QWEN_IMAGE_2_1_IMAGE_MODEL:
            return { model: draft.model, controls: { ...draft.qwenImage2_1 } };
        case FLUX_2_KLEIN_4B_IMAGE_MODEL:
            return { model: draft.model, controls: { ...draft.flux2Klein4b } };
        default: return assertNever(draft.model);
    }
}

export function getActiveGenerateArchiveFields(draft: GenerateRunDraft): ImageModelArchiveFields {
    const model = sanitizeImageModel(draft.model);
    return buildImageModelArchiveFields(model, draft[resolveImageModelDraftKey(model)]);
}

export const getImageModelDraftKey = resolveImageModelDraftKey;

function parseGenerateBatchSnapshot(value: string): GenerateBatchSnapshot | null {
    try {
        return sanitizeGenerateBatchSnapshot(JSON.parse(value) as unknown);
    } catch {
        return null;
    }
}

function sanitizeGenerateBatchSnapshot(value: unknown): GenerateBatchSnapshot | null {
    const record = asRecord(value);
    if (!record) {
        return null;
    }

    const results = Array.isArray(record.results)
        ? record.results.map(sanitizeGenerateResultSlot).filter((result): result is GenerateResultSlot => result !== null)
        : [];

    if (results.length === 0) {
        return null;
    }

    const storedDraft = asRecord(record.draft);
    const draft = storedDraft ? sanitizeGenerateDraft(storedDraft) : null;

    return {
        results,
        references: sanitizeReferenceDataUrls(record.references),
        draft: draft && isStoredImageModelSlug(storedDraft?.model) ? { ...draft, model: storedDraft.model } : draft,
        lineageSource: sanitizeGenerateLineageSource(record.lineageSource),
    };
}

function sanitizeGenerateResultSlot(value: unknown): GenerateResultSlot | null {
    const record = asRecord(value);
    if (!record) {
        return null;
    }

    const slotIndex = coerceSlotIndex(record.slotIndex);
    if (slotIndex === null) {
        return null;
    }

    if (record.status === 'success' && typeof record.imageUrl === 'string' && record.imageUrl.length > 0) {
        return {
            slotIndex,
            status: 'success',
            imageUrl: record.imageUrl,
            isSaved: record.isSaved === true,
            actualParameters: parseActualImageParameters(record.actualParameters),
            costLedger: sanitizeApiCostLedger(record.costLedger),
            ...(typeof record.archiveImageId === 'string' && record.archiveImageId
                ? { archiveImageId: record.archiveImageId }
                : {}),
        };
    }

    if (record.status === 'failed' && typeof record.error === 'string' && record.error.length > 0) {
        const actualParameters = parseActualImageParameters(record.actualParameters);
        return {
            slotIndex,
            status: 'failed',
            error: record.error,
            ...(actualParameters ? { actualParameters } : {}),
        };
    }

    return null;
}

function sanitizeReferenceDataUrls(value: unknown): string[] | null {
    return Array.isArray(value) && value.every((reference) => typeof reference === 'string')
        ? value
        : null;
}

function sanitizeGenerateLineageSource(value: unknown): GenerateLineageSource | null {
    const record = asRecord(value);
    if (!record || typeof record.archiveImageId !== 'string' || !record.archiveImageId) {
        return null;
    }

    return {
        archiveImageId: record.archiveImageId,
        stepId: typeof record.stepId === 'string' ? record.stepId : null,
    };
}

function coerceSlotIndex(value: unknown): number | null {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
        return null;
    }

    return value;
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' ? value as Record<string, unknown> : null;
}
