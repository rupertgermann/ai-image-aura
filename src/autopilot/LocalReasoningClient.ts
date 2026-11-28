import { LOCAL_PROVIDER } from '../utils/openaiModels';
import type { ReasoningClient } from './ReasoningClient';
import { parseLocalReasoningConfig, type LocalReasoningConfig } from './localReasoningConfig';

export function createLocalReasoningClient(config: LocalReasoningConfig, fetchImpl: typeof fetch = fetch): ReasoningClient {
    const settings = parseLocalReasoningConfig(config);
    if (!settings) throw new Error('Configure a loopback URL and a local vision model in Settings.');

    const { baseUrl, model } = settings;
    return {
        provider: LOCAL_PROVIDER,
        model,
        async createResponse({ systemPrompt, userText, imageDataUrl, responseSchema }) {
            if (imageDataUrl && !imageDataUrl.startsWith('data:image/')) {
                throw new Error('Local image evaluation requires an inline image.');
            }

            let response: Response;
            try {
                response = await fetchImpl(`${baseUrl}/v1/chat/completions`, {
                    method: 'POST',
                    credentials: 'omit',
                    redirect: 'error',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        model,
                        stream: false,
                        messages: [
                            { role: 'system', content: systemPrompt },
                            { role: 'user', content: imageDataUrl ? [
                                { type: 'text', text: userText },
                                { type: 'image_url', image_url: { url: imageDataUrl } },
                            ] : userText },
                        ],
                        ...(responseSchema ? {
                            response_format: {
                                type: 'json_schema',
                                json_schema: { name: 'satisfaction_evaluation', schema: responseSchema },
                            },
                        } : {}),
                    }),
                });
            } catch {
                throw new Error(`Could not reach the local reasoning server at ${baseUrl}. Check that the server is running and allows this app through CORS.`);
            }

            const data: unknown = await response.json().catch(() => null);
            if (!response.ok) {
                const error = isRecord(data) ? data.error : null;
                const detail = isRecord(error) ? error.message : error;
                const message = typeof detail === 'string' && detail.trim() ? ` ${detail.trim()}` : '';
                const vision = imageDataUrl ? ' Image evaluation requires a vision-capable model.' : '';
                throw new Error(`Local reasoning model ${model} returned HTTP ${response.status}.${message}${vision}`);
            }

            const firstChoice: unknown = isRecord(data) && Array.isArray(data.choices) ? data.choices[0] : null;
            const choice = isRecord(firstChoice) ? firstChoice : null;
            if (choice?.finish_reason === 'length') {
                throw new Error(`Local reasoning model ${model} reached its token limit. Increase the context length in your local reasoning server or use a shorter prompt.`);
            }
            const message = isRecord(choice?.message) ? choice.message : null;
            const outputText = message?.content;
            if (typeof outputText !== 'string' || !outputText.trim()) {
                throw new Error(`No text response returned from local reasoning model ${model}. Check that the model is loaded and supports the request.`);
            }

            return { outputText };
        },
    };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
