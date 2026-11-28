import type { ReasoningClient } from './ReasoningClient';
import { buildReasoningCostLedger } from '../costs/apiCost';
import type { ApiCostLedger } from '../db/types';

export const PROMPT_REFINER_PROMPT_VERSION = 'prompt-refiner.v3';

export const PROMPT_REFINER_SYSTEM_PROMPT = [
    `Version: ${PROMPT_REFINER_PROMPT_VERSION}`,
    'Revise the current image prompt with the smallest changes needed to fix the specific visual problems identified in the feedback.',
    'Follow the user\'s goal and preserve the intended subject, composition, counts, and exclusions outside the requested correction.',
    'Put required on-image text in quotation marks verbatim. Preserve its specified placement and typography, and exclude extra text when exact wording is requested.',
    'Preserve the numbered reference images and their assigned roles. Name the image and its role together when the mapping is known.',
    'If the feedback offers no concrete correction consistent with the goal, return the current prompt unchanged.',
    'Return only the image prompt.',
].join('\n');

export interface PromptRefiner {
    refine(input: { goal: string; currentPrompt: string; feedback: string[]; apiKey?: string }): Promise<PromptRefinement>;
}

export interface PromptRefinement {
    prompt: string;
    costLedger?: ApiCostLedger;
}

export function createPromptRefiner(client: ReasoningClient): PromptRefiner {
    return {
        async refine(input) {
            const response = await client.createResponse({
                apiKey: input.apiKey,
                systemPrompt: PROMPT_REFINER_SYSTEM_PROMPT,
                userText: [
                    `Goal:\n${input.goal.trim()}`,
                    `Current prompt:\n${input.currentPrompt.trim()}`,
                    `Feedback:\n${input.feedback.map((entry) => `- ${entry}`).join('\n')}`,
                ].join('\n\n'),
            });

            const prompt = response.outputText.trim();
            if (!prompt) {
                throw new Error('Prompt refiner returned an empty prompt');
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
            operation: 'prompt-refinement',
            label: 'Prompt refinement',
            usage,
        }),
    };
}
