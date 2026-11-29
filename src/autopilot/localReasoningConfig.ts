export interface LocalReasoningConfig {
    baseUrl: string;
    model: string;
}

export function normalizeLoopbackServerUrl(value: unknown): string | null {
    if (typeof value !== 'string' || !/^https?:\/\//i.test(value.trim())) return null;

    try {
        const url = new URL(value);
        if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return null;
        if (url.href !== url.origin + url.pathname) return null;
        return url.origin + url.pathname.replace(/\/+$/, '');
    } catch {
        return null;
    }
}

export function normalizeLocalReasoningBaseUrl(value: unknown): string | null {
    const url = normalizeLoopbackServerUrl(value);
    if (!url) return null;

    const { origin } = new URL(url);
    return url === origin || url === `${origin}/v1` ? origin : null;
}

export function parseLocalReasoningConfig(value: unknown): LocalReasoningConfig | null {
    if (!value || typeof value !== 'object' || !('baseUrl' in value) || !('model' in value)) return null;

    const baseUrl = normalizeLocalReasoningBaseUrl(value.baseUrl);
    const model = typeof value.model === 'string' ? value.model.trim() : '';
    return baseUrl && model ? { baseUrl, model } : null;
}
