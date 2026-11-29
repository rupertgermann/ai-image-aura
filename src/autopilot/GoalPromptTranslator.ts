import type { ReasoningClient } from './ReasoningClient';
import { buildReasoningCostLedger } from '../costs/apiCost';
import type { ApiCostLedger } from '../db/types';

export const GOAL_PROMPT_TRANSLATOR_PROMPT_VERSION = 'goal-prompt-translator.v3';

export const GOAL_PROMPT_TRANSLATOR_SYSTEM_PROMPT = [
    `Version: ${GOAL_PROMPT_TRANSLATOR_PROMPT_VERSION}`,
    'You convert a creative goal into a single concise image generation prompt.',
    'Describe the main subject and composition, including relevant framing, placement, and spatial relationships. Preserve explicit requirements such as counts and exclusions.',
    'Put required on-image text in quotation marks verbatim. Preserve its specified placement and typography, and exclude extra text when exact wording is requested.',
    'Identify reference images by number and role when specified, such as subject, style, or background. Preserve the mapping provided by the user.',
    'Return only the image prompt.',
].join('\n');

export interface GoalPromptTranslator {
    translate(input: { goal: string; apiKey?: string }): Promise<GoalPromptTranslation>;
}

export interface GoalPromptTranslation {
    prompt: string;
    costLedger?: ApiCostLedger;
}

export function createGoalPromptTranslator(client: ReasoningClient): GoalPromptTranslator {
    return {
        async translate(input) {
            const response = await client.createResponse({
                apiKey: input.apiKey,
                systemPrompt: GOAL_PROMPT_TRANSLATOR_SYSTEM_PROMPT,
                userText: `Creative goal:\n${input.goal.trim()}`,
            });

            const prompt = response.outputText.trim();
            if (!prompt) {
                throw new Error('Goal prompt translator returned an empty prompt');
            }

            return {
                prompt,
                ...buildReasoningCost(client, response.usage),
            };
        },
    };
}

function buildReasoningCost(client: ReasoningClient, usage: unknown): { costLedger?: ApiCostLedger } {
    if (!client.provider || !client.model) {
        return {};
    }

    return {
        costLedger: buildReasoningCostLedger({
            provider: client.provider,
            model: client.model,
            operation: 'goal-translation',
            label: 'Goal translation',
            usage,
        }),
    };
}
