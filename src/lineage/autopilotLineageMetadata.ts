import { buildImageModelArchiveFields } from '../image-models/ImageModelControls';
import type { GenerateImageSettings } from '../image-workflow/ImageWorkflow';
import type { ActualImageParameters, ApiCostLedger } from '../db/types';
import { buildLineageImageModel, getLineageImageSize, readLineageImageModel, type LineageImageModel } from './generateLineageMetadata';
import {
    isStoredImageModelSlug,
    type StoredImageModelSlug,
    isReasoningModelSlug,
    LOCAL_REASONING_MODEL,
    type ImageModelSlug,
    type StoredReasoningModelSlug,
} from '../utils/openaiModels';
import { buildLocalRunInputAssets, type LocalRunInputAssets } from './localRunInputs';

export interface AutopilotLineageGoal {
    text: string;
}

export interface AutopilotLineageIteration {
    number: number;
}

export interface AutopilotLineageEvaluation {
    score: number;
    feedback: string[];
}

export interface AutopilotLineageReplayImage {
    dataUrl: string;
}

export interface AutopilotLineageRun {
    label: string;
}

export interface AutopilotLineageReasoningModel {
    slug: StoredReasoningModelSlug;
    modelId?: string;
}

export interface AutopilotLineageDimensions {
    width: number;
    height: number;
}

export interface AutopilotLineageMetadata extends Record<string, unknown> {
    goal: AutopilotLineageGoal;
    iteration: AutopilotLineageIteration;
    evaluation: AutopilotLineageEvaluation;
    replayImage: AutopilotLineageReplayImage;
    run: AutopilotLineageRun;
    reasoningModel: AutopilotLineageReasoningModel | null;
    imageModel: LineageImageModel;
    dimensions: AutopilotLineageDimensions;
    prompt: string;
    model: ImageModelSlug;
    quality: string;
    aspectRatio: string;
    background: string;
    width: number;
    height: number;
    imageSize: string | null;
    style: string;
    lighting: string;
    palette: string;
    goalText: string;
    iterationNumber: number;
    evaluatorScore: number;
    evaluatorFeedback: string[];
    outputImageDataUrl: string;
    runLabel: string;
    actualParameters?: ActualImageParameters;
    costLedger?: ApiCostLedger;
    references?: string[];
    localRunInputs?: LocalRunInputAssets;
}

export interface AutopilotTimelineMetadata {
    goalText: string | null;
    iterationNumber: number | null;
    evaluatorScore: number | null;
    evaluatorFeedback: string[];
    replayImageDataUrl: string | null;
    runLabel: string;
}

export interface AutopilotGenerateReplayMetadata {
    imageModel: LineageImageModel | null;
    model: StoredImageModelSlug | null;
    prompt: string | null;
    style: string | null;
    lighting: string | null;
    palette: string | null;
    quality: unknown;
    aspectRatio: string | null;
    imageSize: unknown;
    background: unknown;
}

export function buildAutopilotLineageMetadata(input: {
    goal: string;
    reasoningModel?: string;
    localReasoningModelId?: string;
    iterationNumber: number;
    evaluation: {
        score: number;
        feedback: string[];
    };
    prompt: string;
    settings: GenerateImageSettings;
    outputImageDataUrl: string;
    actualParameters?: ActualImageParameters;
    costLedger?: ApiCostLedger;
    references?: string[];
}): AutopilotLineageMetadata {
    const { model, controls } = input.settings;
    const archiveFields = buildImageModelArchiveFields(model, controls);
    const localRun = input.actualParameters?.localRun;
    const width = localRun?.actual.width ?? archiveFields.width;
    const height = localRun?.actual.height ?? archiveFields.height;
    const runLabel = buildAutopilotRunLabel(input.goal);
    const feedback = input.evaluation.feedback.filter((entry) => entry.trim().length > 0);

    return {
        ...(input.references !== undefined ? localRun
            ? { localRunInputs: buildLocalRunInputAssets(input.references) }
            : { references: input.references.slice() } : {}),
        goal: {
            text: input.goal,
        },
        iteration: {
            number: input.iterationNumber,
        },
        evaluation: {
            score: input.evaluation.score,
            feedback,
        },
        replayImage: {
            dataUrl: input.outputImageDataUrl,
        },
        run: {
            label: runLabel,
        },
        reasoningModel: buildAutopilotReasoningModel(input.reasoningModel, input.localReasoningModelId),
        imageModel: buildLineageImageModel(model, controls),
        dimensions: {
            width,
            height,
        },
        prompt: input.prompt,
        model,
        quality: archiveFields.quality,
        aspectRatio: archiveFields.aspectRatio,
        background: archiveFields.background,
        width,
        height,
        imageSize: getLineageImageSize(model, archiveFields.quality),
        style: input.settings.style,
        lighting: input.settings.lighting,
        palette: input.settings.palette,
        goalText: input.goal,
        iterationNumber: input.iterationNumber,
        evaluatorScore: input.evaluation.score,
        evaluatorFeedback: feedback,
        outputImageDataUrl: input.outputImageDataUrl,
        runLabel,
        ...(input.actualParameters ? { actualParameters: input.actualParameters } : {}),
        ...(input.costLedger ? { costLedger: input.costLedger } : {}),
    };
}

export function readAutopilotTimelineMetadata(metadata: Record<string, unknown>): AutopilotTimelineMetadata {
    const goal = asRecord(metadata.goal);
    const iteration = asRecord(metadata.iteration);
    const evaluation = asRecord(metadata.evaluation);
    const replayImage = asRecord(metadata.replayImage);
    const run = asRecord(metadata.run);
    const goalText = asString(goal?.text) ?? asString(metadata.goalText);

    return {
        goalText,
        iterationNumber: asFiniteNumber(iteration?.number) ?? asFiniteNumber(metadata.iterationNumber),
        evaluatorScore: asFiniteNumber(evaluation?.score) ?? asFiniteNumber(metadata.evaluatorScore),
        evaluatorFeedback: readStringArray(evaluation?.feedback, metadata.evaluatorFeedback),
        replayImageDataUrl: asString(replayImage?.dataUrl) ?? asString(metadata.outputImageDataUrl),
        runLabel: asString(run?.label) ?? asString(metadata.runLabel) ?? buildAutopilotRunLabel(goalText),
    };
}

export function readAutopilotGenerateReplayMetadata(metadata: Record<string, unknown>): AutopilotGenerateReplayMetadata {
    const imageModel = readLineageImageModel(metadata);

    return {
        imageModel,
        model: imageModel?.slug ?? (isStoredImageModelSlug(metadata.model) ? metadata.model : null),
        prompt: asString(metadata.prompt),
        style: asString(metadata.style),
        lighting: asString(metadata.lighting),
        palette: asString(metadata.palette),
        quality: metadata.quality,
        aspectRatio: asString(metadata.aspectRatio),
        imageSize: metadata.imageSize,
        background: metadata.background,
    };
}

function buildAutopilotReasoningModel(slug: string | undefined, modelId: string | undefined): AutopilotLineageReasoningModel | null {
    if (!isReasoningModelSlug(slug)) return null;
    return slug === LOCAL_REASONING_MODEL && modelId ? { slug, modelId } : { slug };
}

function buildAutopilotRunLabel(goalText: string | null) {
    const goal = excerpt(goalText, 36);
    return goal ? `Autopilot Run · ${goal}` : 'Autopilot Run';
}

function excerpt(value: string | null, maxLength: number) {
    if (!value) {
        return null;
    }

    const normalized = value.trim().replace(/\s+/g, ' ');
    if (normalized.length <= maxLength) {
        return normalized;
    }

    return `${normalized.slice(0, maxLength - 1)}...`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}

function asString(value: unknown) {
    return typeof value === 'string' && value.trim() ? value : null;
}

function asFiniteNumber(value: unknown) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readStringArray(primary: unknown, fallback: unknown) {
    const primaryValues = asStringArray(primary);
    return primaryValues.length > 0 ? primaryValues : asStringArray(fallback);
}

function asStringArray(value: unknown) {
    return Array.isArray(value)
        ? value.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
        : [];
}
