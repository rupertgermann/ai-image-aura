import { normalizeLocalReasoningBaseUrl } from './localReasoningConfig';

export interface LocalReasoningCatalog {
    modelIds: string[];
    visionVerified: boolean;
}

interface LocalReasoningModel {
    id: string;
    vision: boolean | undefined;
}

export async function testLocalReasoningConnection(baseUrl: string): Promise<LocalReasoningCatalog> {
    const origin = normalizeLocalReasoningBaseUrl(baseUrl);
    if (!origin) throw new Error('Enter a loopback URL for the local reasoning server.');

    const signal = AbortSignal.timeout(8_000);
    let reachedServer = false;
    const read = async (path: string, init?: RequestInit): Promise<unknown> => {
        try {
            const response = await fetch(`${origin}${path}`, { ...init, credentials: 'omit', redirect: 'error', signal });
            reachedServer = true;
            return response.ok ? await response.json() : null;
        } catch {
            return null;
        }
    };

    const ollama = readRows(await read('/api/tags'), 'models');
    if (ollama) {
        const models = await Promise.all(ollama.filter(isRecord).map(async (row): Promise<LocalReasoningModel | null> => {
            const id = readId(row.name) ?? readId(row.model);
            if (!id || isRemote(row)) return null;
            if (Array.isArray(row.capabilities)) return { id, vision: row.capabilities.includes('vision') };

            const details = await read('/api/show', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ model: id }),
            });
            if (!isRecord(details)) return { id, vision: undefined };
            if (isRemote(details)) return null;
            const vision = Array.isArray(details.capabilities) ? details.capabilities.includes('vision') : undefined;
            return { id, vision };
        }));
        return selectVisionModels(models);
    }

    const lmStudio = readRows(await read('/api/v1/models'), 'models');
    if (lmStudio) {
        const models = lmStudio.filter(isRecord).flatMap((row): LocalReasoningModel[] => {
            if (row.type !== 'llm') return [];
            const vision = isRecord(row.capabilities) && typeof row.capabilities.vision === 'boolean'
                ? row.capabilities.vision : undefined;
            const instances = Array.isArray(row.loaded_instances) ? row.loaded_instances.filter(isRecord) : [];
            return [row.key, ...instances.map((instance) => instance.id)].flatMap((value) => {
                const id = readId(value);
                return id ? [{ id, vision }] : [];
            });
        });
        return selectVisionModels(models);
    }

    const compatible = readRows(await read('/v1/models'), 'data');
    if (compatible) {
        const modelIds = compatible.filter(isRecord).filter((row) => !isRemote(row)).flatMap((row) => {
            const id = readId(row.id);
            return id ? [id] : [];
        });
        return { modelIds: [...new Set(modelIds)], visionVerified: false };
    }

    if (!reachedServer) {
        throw new Error(`Could not reach the local reasoning server at ${origin}. Check the URL, server, and CORS settings.`);
    }
    throw new Error(`The server at ${origin} did not return a model list. Check that its local API is available without authentication.`);
}

function selectVisionModels(models: (LocalReasoningModel | null)[]): LocalReasoningCatalog {
    const confirmed: string[] = [];
    const unverified: string[] = [];
    for (const model of models) {
        if (model?.vision === true) confirmed.push(model.id);
        if (model && model.vision === undefined) unverified.push(model.id);
    }
    return {
        modelIds: [...new Set(confirmed.length ? confirmed : unverified)],
        visionVerified: confirmed.length > 0 || unverified.length === 0,
    };
}

function readRows(body: unknown, key: string): unknown[] | null {
    return isRecord(body) && Array.isArray(body[key]) ? body[key] : null;
}

function readId(value: unknown): string | null {
    return typeof value === 'string' ? value.trim() || null : null;
}

function isRemote(row: Record<string, unknown>) {
    return Boolean(row.remote_model || row.remote_host);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
