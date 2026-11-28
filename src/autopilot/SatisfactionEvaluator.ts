import type { ReasoningClient } from './ReasoningClient';
import { buildReasoningCostLedger } from '../costs/apiCost';
import type { ApiCostLedger } from '../db/types';
import { LOCAL_PROVIDER } from '../utils/openaiModels';

export const SATISFACTION_EVALUATOR_PROMPT_VERSION = 'satisfaction-evaluator.v2';

export const SATISFACTION_EVALUATOR_SYSTEM_PROMPT = [
    `Version: ${SATISFACTION_EVALUATOR_PROMPT_VERSION}`,
    'You evaluate how well an image satisfies a creative goal.',
    'Return strict JSON with this shape:',
    '{"score": number, "feedback": string[]}',
    'Rules:',
    '- score must be an integer from 0 to 100',
    '- feedback must contain 1 to 4 specific, visual, actionable sentences',
    '- focus on observable mismatches between the image and the goal',
    '- check required on-image text from the goal or starting prompt for exact spelling and legibility. Use the goal if they conflict. Lower the score and report missing, misspelled, or unreadable text.',
    '- do not include markdown fences or commentary outside the JSON',
].join('\n');

const FALLBACK_EVALUATION = {
    score: 0,
    feedback: ['Unable to evaluate the image against the goal. Try another iteration.'],
};

export interface SatisfactionEvaluation {
    score: number;
    feedback: string[];
    costLedger?: ApiCostLedger;
}

export interface SatisfactionEvaluator {
    evaluate(input: { imageDataUrl: string; goal: string; startingPrompt: string; apiKey?: string }): Promise<SatisfactionEvaluation>;
}

export function createSatisfactionEvaluator(client: ReasoningClient): SatisfactionEvaluator {
    return {
        async evaluate(input) {
            const response = await client.createResponse({
                apiKey: input.apiKey,
                systemPrompt: SATISFACTION_EVALUATOR_SYSTEM_PROMPT,
                userText: `Goal:\n${input.goal.trim()}\n\nStarting prompt:\n${input.startingPrompt.trim()}`,
                imageDataUrl: input.imageDataUrl,
                responseSchema: {
                    type: 'object',
                    properties: {
                        score: { type: 'number' },
                        feedback: {
                            type: 'array',
                            items: { type: 'string' },
                        },
                    },
                    required: ['score', 'feedback'],
                },
            });

            const evaluation = parseEvaluation(response.outputText);
            if (client.provider === LOCAL_PROVIDER && evaluation === FALLBACK_EVALUATION) {
                throw new Error('Local image evaluation did not return a score and feedback. Select a vision-capable model that supports structured output.');
            }

            return {
                ...evaluation,
                ...buildReasoningCost(client, response.usage),
            };
        },
    };
}

export function parseEvaluation(outputText: string): SatisfactionEvaluation {
    try {
        const parsed = JSON.parse(outputText) as unknown;
        if (!parsed || typeof parsed !== 'object') {
            return FALLBACK_EVALUATION;
        }

        const record = parsed as { score?: unknown; feedback?: unknown };
        const score = clampScore(record.score);
        const feedback = normalizeFeedback(record.feedback);

        if (feedback.length === 0) {
            return FALLBACK_EVALUATION;
        }

        return { score, feedback };
    } catch {
        return FALLBACK_EVALUATION;
    }
}

function clampScore(value: unknown) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return 0;
    }

    return Math.min(100, Math.max(0, Math.round(value)));
}

function normalizeFeedback(value: unknown) {
    if (!Array.isArray(value)) {
        return [];
    }

    return value
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => entry.trim())
        .filter(Boolean)
        .slice(0, 4);
}

function buildReasoningCost(client: ReasoningClient, usage: unknown): { costLedger?: ApiCostLedger } {
    if (!client.provider || !client.model) {
        return {};
    }

    return {
        costLedger: buildReasoningCostLedger({
            provider: client.provider,
            model: client.model,
            operation: 'satisfaction-evaluation',
            label: 'Satisfaction evaluation',
            usage,
        }),
    };
}
