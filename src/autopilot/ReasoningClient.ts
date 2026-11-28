import { openAiResponsesClient, type OpenAiResponsesClient, type OpenAiResponsesResponse } from '../utils/openai';
import { GEMINI_FLASH_REASONING_MODEL, GOOGLE_PROVIDER, OPENAI_PROVIDER, OPENAI_RESPONSES_MODEL, REASONING_MODEL_REGISTRY, assertNever, type HostedReasoningModelSlug, type Provider } from '../utils/openaiModels';

export interface ReasoningClientRequest {
    apiKey?: string;
    systemPrompt: string;
    userText: string;
    imageDataUrl?: string;
    responseSchema?: unknown;
}

export type ReasoningClientResponse = OpenAiResponsesResponse;

export interface ReasoningClient {
    provider?: Provider;
    model?: string;
    createResponse(request: ReasoningClientRequest): Promise<ReasoningClientResponse>;
}

export function createOpenAiReasoningClient(client: OpenAiResponsesClient = openAiResponsesClient): ReasoningClient {
    return {
        provider: OPENAI_PROVIDER,
        model: OPENAI_RESPONSES_MODEL,
        async createResponse(request) {
            if (!request.apiKey) throw new Error('Please set the OpenAI API key for the reasoning model in Settings first.');
            return client.createResponse({ ...request, apiKey: request.apiKey });
        },
    };
}

export function createGeminiReasoningClient(fetchImpl: typeof fetch = fetch): ReasoningClient {
    const config = REASONING_MODEL_REGISTRY[GEMINI_FLASH_REASONING_MODEL];
    return {
        provider: GOOGLE_PROVIDER,
        model: config.apiModel,
        async createResponse(request) {
            if (!request.apiKey) throw new Error('Please set the Google API key for the reasoning model in Settings first.');
            const response = await fetchImpl(config.endpoint, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-goog-api-key': request.apiKey,
                },
                body: JSON.stringify(buildGeminiReasoningRequest(request)),
            });

            if (!response.ok) {
                const errorData = await response.json().catch((): { error?: { message?: string } } | null => null);
                throw new Error(errorData?.error?.message || `Google Gemini API Error: ${response.status}`);
            }

            const data: unknown = await response.json();
            const outputText = extractGeminiReasoningText(data);
            const usage = extractGeminiReasoningUsage(data);
            if (!outputText) {
                throw new Error('No text response returned from Google Gemini');
            }

            return {
                outputText,
                ...(usage ? { usage } : {}),
            };
        },
    };
}

export const openAiReasoningClient = createOpenAiReasoningClient();
export const geminiReasoningClient = createGeminiReasoningClient();

export function resolveReasoningClient(slug: HostedReasoningModelSlug): ReasoningClient {
    switch (slug) {
        case OPENAI_RESPONSES_MODEL: return openAiReasoningClient;
        case GEMINI_FLASH_REASONING_MODEL: return geminiReasoningClient;
        default: return assertNever(slug);
    }
}

export function buildGeminiReasoningRequest(request: ReasoningClientRequest) {
    return {
        systemInstruction: {
            parts: [{ text: request.systemPrompt }],
        },
        contents: [{
            role: 'user',
            parts: [
                { text: request.userText },
                ...(request.imageDataUrl ? [dataUrlToInlineDataPart(request.imageDataUrl)] : []),
            ],
        }],
        generationConfig: {
            ...(request.responseSchema
                ? {
                    responseMimeType: 'application/json',
                    responseSchema: request.responseSchema,
                }
                : {}),
        },
    };
}

export function extractGeminiReasoningText(data: unknown) {
    if (!data || typeof data !== 'object') {
        return null;
    }

    if (!('candidates' in data) || data.candidates === undefined) {
        return null;
    }
    if (!Array.isArray(data.candidates)) {
        throw new Error('Malformed response from Google Gemini');
    }

    const textParts: string[] = [];
    for (const candidate of data.candidates) {
        if (!isRecord(candidate)) throw new Error('Malformed response from Google Gemini');
        if (candidate.content === undefined) continue;
        if (!isRecord(candidate.content)) throw new Error('Malformed response from Google Gemini');
        const parts = candidate.content.parts;
        if (parts === undefined) continue;
        if (!Array.isArray(parts)) throw new Error('Malformed response from Google Gemini');
        for (const part of parts) {
            if (!isRecord(part)) throw new Error('Malformed response from Google Gemini');
            if (typeof part.text === 'string' && part.text.trim()) {
                textParts.push(part.text.trim());
            }
        }
    }

    return textParts.join('\n') || null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function extractGeminiReasoningUsage(data: unknown): Record<string, number> | null {
    if (!data || typeof data !== 'object') {
        return null;
    }

    const usageMetadata = (data as { usageMetadata?: unknown }).usageMetadata;
    if (!usageMetadata || typeof usageMetadata !== 'object' || Array.isArray(usageMetadata)) {
        return null;
    }

    const entries = Object.entries(usageMetadata)
        .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1]));

    return entries.length > 0 ? Object.fromEntries(entries) : null;
}

function dataUrlToInlineDataPart(dataUrl: string) {
    const [header, data] = dataUrl.split(',');
    const mimeType = header.match(/^data:(.+);base64$/)?.[1] ?? 'image/png';

    return {
        inline_data: {
            mime_type: mimeType,
            data: data ?? dataUrl,
        },
    };
}
