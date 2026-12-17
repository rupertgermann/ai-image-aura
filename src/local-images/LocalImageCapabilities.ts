import {
    FLUX_2_KLEIN_4B_IMAGE_MODEL,
    FLUX_3_IMAGE_KLEIN_IMAGE_MODEL,
    IDEOGRAM_4_6_DEV_IMAGE_MODEL,
    KREA_2_TURBO_IMAGE_MODEL,
    MINIMAX_H3_IMAGE_MODEL,
    MOSS_IMAGE_SFT_IMAGE_MODEL,
    QWEN_IMAGE_2_1_IMAGE_MODEL,
    QWEN_IMAGE_LAYERED_IMAGE_MODEL,
    Z_IMAGE_TURBO_IMAGE_MODEL,
    isLocalImageModelSlug,
    resolveImageModelConfig,
    type ImageModelOperations,
    type LocalImageModelSlug,
} from '../utils/openaiModels';

export const NATIVE_CAPABILITIES_PATH = '/sdcpp/v1/capabilities';
const AURA_CAPABILITIES_PATH = '/aura/v1/capabilities';
// The adapter returns this exact startup reason in both capabilities and pre-inference 503s.
export const IDEOGRAM_LOADING_REASON = 'The Ideogram runtime and offline screening are loading. Try again shortly.';
const NATIVE_RUNTIME = 'sdcpp';

export interface LocalImageRouteFeatures extends ImageModelOperations {
    magicPrompt: boolean;
    snapback: boolean;
    imageLora: boolean;
    samplingSteps: boolean;
    advancedSampling: boolean;
    editExactSize: boolean;
}

export interface LocalImageRouteAdapter {
    id: string;
    revision: string;
    captionDropout: boolean;
    label?: string;
}

export interface LocalImageModelRoute {
    id: LocalImageModelSlug;
    runtime: string;
    runtimeRevision?: string;
    weightRevision?: string;
    routing: 'direct' | 'llama-swap';
    ready?: boolean;
    reason?: string;
    features: LocalImageRouteFeatures;
    adapters: LocalImageRouteAdapter[];
}

type LocalServerConnectionError = { status: 'http-error'; httpStatus: number } | { status: 'unreachable'; url: string };
export type LocalServerConnectionResult = { status: 'connected'; modelIds: string[] } | LocalServerConnectionError;
export type LocalImageModelsResult = { status: 'connected'; modelIds: string[]; models: LocalImageModelRoute[] } | LocalServerConnectionError;

interface ListedLocalModel {
    id: string;
    metadata?: Record<string, unknown>;
    routing: LocalImageModelRoute['routing'];
}

export async function testLocalServerConnection(url: string, fetchImpl: typeof fetch = fetch): Promise<LocalServerConnectionResult> {
    const result = await readModelList(url.replace(/\/+$/, ''), fetchImpl);
    if (result.status !== 'connected') return result;
    return { status: 'connected', modelIds: result.entries.map(({ id }) => id) };
}

const miniMaxAccessKey = 'aura_minimax_authorized_server';

export function miniMaxEnabled(url: string) {
    try {
        return sessionStorage.getItem(miniMaxAccessKey) === url.replace(/\/+$/, '');
    } catch {
        return false;
    }
}

export function setMiniMaxEnabled(url: string, enabled: boolean) {
    if (enabled) sessionStorage.setItem(miniMaxAccessKey, url.replace(/\/+$/, ''));
    else sessionStorage.removeItem(miniMaxAccessKey);
}

export async function discoverLocalImageModels(url: string, fetchImpl: typeof fetch = fetch): Promise<LocalImageModelsResult> {
    const server = await inspectLocalImageServer(url, fetchImpl);
    if (server.status !== 'connected') return server;

    const models = new Map<LocalImageModelSlug, LocalImageModelRoute>();
    for (const { id, metadata, routing } of server.entries) {
        if (isLocalImageModelSlug(id)) models.set(id, parseRoute(id, routing, metadata));
    }
    if (server.direct) models.set(server.direct.id, server.direct);
    for (const route of server.adapters) models.set(route.id, route);
    const modelIds = server.entries.map(({ id }) => id);
    for (const id of models.keys()) if (!modelIds.includes(id)) modelIds.push(id);
    // Keep the reported ID for Settings, but exclude the route from all pickers until authorized.
    if (models.has(MINIMAX_H3_IMAGE_MODEL) && !miniMaxEnabled(url)) models.delete(MINIMAX_H3_IMAGE_MODEL);
    return { status: 'connected', modelIds, models: [...models.values()] };
}

export function canSelectLocalImageModel(route: LocalImageModelRoute) {
    return route.ready !== false || (route.id === IDEOGRAM_4_6_DEV_IMAGE_MODEL && route.reason === IDEOGRAM_LOADING_REASON);
}

export async function waitForIdeogram(url: string, routing: LocalImageModelRoute['routing'], fetchImpl: typeof fetch, signal?: AbortSignal) {
    const prefix = routing === 'direct' ? '' : upstreamModelPrefix(IDEOGRAM_4_6_DEV_IMAGE_MODEL);
    const endpoint = `${url.replace(/\/+$/, '')}${prefix}${AURA_CAPABILITIES_PATH}`;
    const deadline = Date.now() + 300_000;
    for (;;) {
        signal?.throwIfAborted();
        const response = await readLocalJson(endpoint, fetchImpl);
        signal?.throwIfAborted();
        const route = readAuraRoutes(response, routing).find(({ id }) => id === IDEOGRAM_4_6_DEV_IMAGE_MODEL);
        if (route?.ready === true) return route;
        if (route?.reason !== IDEOGRAM_LOADING_REASON) {
            throw new Error(route?.reason || 'Ideogram requires the AURA adapter with local screening. Install or restart its selected runtime.');
        }
        if (Date.now() >= deadline) throw new Error('Ideogram is still loading after five minutes. Check the local server logs and try again.');
        await new Promise(resolve => setTimeout(resolve, 1_000));
    }
}

export async function discoverLocalImageModel(url: string, model: LocalImageModelSlug, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<LocalImageModelRoute | null> {
    if (model === MINIMAX_H3_IMAGE_MODEL && !miniMaxEnabled(url)) {
        throw new Error('MiniMax-H3-Image is disabled. Test the connection and confirm authorization in Settings → Local server.');
    }
    const result = await discoverLocalImageModels(url, fetchImpl);
    if (result.status === 'unreachable') throw new Error(`Could not reach the local image server at ${result.url}.`);
    if (result.status === 'http-error') throw new Error(`The local image server returned HTTP ${result.httpStatus} for /v1/models. Check the URL in Settings.`);

    const route = result.models.find(({ id }) => id === model);
    if (!route) return null;
    if (!canSelectLocalImageModel(route)) return route;
    if (model === IDEOGRAM_4_6_DEV_IMAGE_MODEL) {
        if (route.routing === 'direct' && route.ready === true) return route;
        return waitForIdeogram(url, route.routing, fetchImpl, signal);
    }
    if (route.routing === 'direct') return route;
    const prefix = `${url.replace(/\/+$/, '')}${upstreamModelPrefix(model)}`;
    if (route.ready === true && !resolveImageModelConfig(model).capabilities.transformMask) {
        return route;
    }
    const native = parseNativeRoute(await readLocalJson(`${prefix}${NATIVE_CAPABILITIES_PATH}`, fetchImpl), 'llama-swap');
    if (!native) return route;
    if (native.id !== model) {
        return {
            ...route,
            ready: false,
            reason: `The selected route loaded ${resolveImageModelConfig(native.id).label}. Check your llama-swap configuration.`,
        };
    }
    return {
        ...native,
        ...route,
        ready: native.ready,
        weightRevision: route.weightRevision ?? native.weightRevision,
        runtimeRevision: route.runtimeRevision ?? native.runtimeRevision,
        features: {
            ...route.features,
            generation: route.features.generation && native.features.generation,
            edits: route.features.edits && native.features.edits,
            layerDecomposition: route.features.layerDecomposition && native.features.layerDecomposition,
            transformMask: route.features.transformMask || native.features.transformMask,
        },
    };
}

export function upstreamModelPrefix(model: string) {
    return `/upstream/${encodeURIComponent(model)}`;
}

export function identifyNativeCheckpoint(value: unknown): LocalImageModelSlug | undefined {
    if (!isRecord(value) || !isRecord(value.model)) return undefined;
    const token = readText(value.model, 'name') ?? readText(value.model, 'stem');
    if (!token) return undefined;
    const name = token.toLowerCase().replace(/[^a-z0-9]/g, '');

    const prefixes: [string, LocalImageModelSlug][] = [
        ['qwenimage21', QWEN_IMAGE_2_1_IMAGE_MODEL],
        ['flux2klein4b', FLUX_2_KLEIN_4B_IMAGE_MODEL],
        ['zimageturbo', Z_IMAGE_TURBO_IMAGE_MODEL],
        ['krea2turbo', KREA_2_TURBO_IMAGE_MODEL],
        ['mossimagesft', MOSS_IMAGE_SFT_IMAGE_MODEL],
        ['flux3imageklein', FLUX_3_IMAGE_KLEIN_IMAGE_MODEL],
        ['minimaxh3image', MINIMAX_H3_IMAGE_MODEL],
        ['ideogram46', IDEOGRAM_4_6_DEV_IMAGE_MODEL],
        ['qwenimagelayered', QWEN_IMAGE_LAYERED_IMAGE_MODEL],
    ];
    return prefixes.find(([prefix]) => name.startsWith(prefix))?.[1];
}

async function inspectLocalImageServer(url: string, fetchImpl: typeof fetch) {
    const serverUrl = url.replace(/\/+$/, '');
    const result = await readModelList(serverUrl, fetchImpl);
    if (result.status !== 'connected') return result;

    const needDirectNative = !result.entries.some(({ id }) => isLocalImageModelSlug(id));
    const [aura, native] = await Promise.all([
        readLocalJson(`${serverUrl}${AURA_CAPABILITIES_PATH}`, fetchImpl),
        needDirectNative ? readLocalJson(`${serverUrl}${NATIVE_CAPABILITIES_PATH}`, fetchImpl) : null,
    ]);
    return { ...result, direct: parseNativeRoute(native, 'direct'), adapters: readAuraRoutes(aura, 'direct') };
}

async function readModelList(serverUrl: string, fetchImpl: typeof fetch): Promise<{
    status: 'connected';
    entries: ListedLocalModel[];
} | LocalServerConnectionError> {
    const result = await readDiscoveryResponse(`${serverUrl}/v1/models`, fetchImpl);
    if (!result) return { status: 'unreachable', url: serverUrl };
    const { response, body } = result;
    if (!response.ok) return { status: 'http-error', httpStatus: response.status };

    const entries = isRecord(body) && Array.isArray(body.data) ? body.data.flatMap((item: unknown): ListedLocalModel[] => {
        if (!isRecord(item) || typeof item.id !== 'string' || !item.id.trim()) return [];
        const swap = isRecord(item.meta) && isRecord(item.meta.llamaswap) ? item.meta.llamaswap : null;
        const metadata = swap && isRecord(swap.aura_model) ? swap.aura_model : undefined;
        return [{ id: item.id.trim(), metadata, routing: metadata?.routing === 'direct' ? 'direct' : 'llama-swap' }];
    }) : [];
    return { status: 'connected', entries };
}

function readAuraRoutes(value: unknown, routing: LocalImageModelRoute['routing']): LocalImageModelRoute[] {
    if (!isRecord(value) || !Array.isArray(value.models)) return [];
    return value.models.flatMap((model: unknown) => isRecord(model) && isLocalImageModelSlug(model.id) && typeof model.runtime === 'string'
        ? [parseRoute(model.id, routing, model)]
        : []);
}

function parseRoute(id: LocalImageModelSlug, routing: LocalImageModelRoute['routing'], metadata?: Record<string, unknown>): LocalImageModelRoute {
    const capabilities = resolveImageModelConfig(id).capabilities;
    const reported = isRecord(metadata?.features) ? metadata.features : {};
    const runtime = readText(metadata, 'runtime') ?? (id === IDEOGRAM_4_6_DEV_IMAGE_MODEL ? 'ideogram-native' : NATIVE_RUNTIME);
    return {
        id,
        runtime,
        routing,
        ready: typeof metadata?.ready === 'boolean' ? metadata.ready : undefined,
        reason: readText(metadata, 'reason'),
        runtimeRevision: readText(metadata, 'runtimeRevision'),
        weightRevision: readText(metadata, 'weightRevision'),
        features: {
            generation: capabilities.generation && reported.generation !== false,
            edits: capabilities.edits && reported.edits !== false,
            layerDecomposition: capabilities.layerDecomposition && reported.layerDecomposition !== false,
            transformMask: (capabilities.transformMask || id === FLUX_3_IMAGE_KLEIN_IMAGE_MODEL) && reported.transformMask === true,
            magicPrompt: reported.magicPrompt === true,
            snapback: reported.snapback === true,
            imageLora: reported.imageLora === true,
            samplingSteps: id === IDEOGRAM_4_6_DEV_IMAGE_MODEL
                ? reported.samplingSteps === true || reported.advancedSampling === true
                : id !== MINIMAX_H3_IMAGE_MODEL,
            advancedSampling: reported.advancedSampling === true,
            editExactSize: reported.editExactSize === true,
        },
        adapters: Array.isArray(metadata?.adapters) ? metadata.adapters.flatMap((adapter: unknown) => {
            if (!isRecord(adapter) || typeof adapter.id !== 'string' || typeof adapter.revision !== 'string') return [];
            return [{ id: adapter.id, revision: adapter.revision, captionDropout: adapter.captionDropout === true, label: readText(adapter, 'label') }];
        }) : [],
    };
}

function parseNativeRoute(value: unknown, routing: LocalImageModelRoute['routing']): LocalImageModelRoute | null {
    if (!isRecord(value)) return null;
    const id = identifyNativeCheckpoint(value);
    if (!id) return null;
    const features = isRecord(value.features) ? value.features : {};
    const checkpoint = isRecord(value.model) ? value.model : undefined;
    const imageReady = value.current_mode === 'img_gen' || isRecord(value.features);
    return parseRoute(id, routing, {
        ready: id !== IDEOGRAM_4_6_DEV_IMAGE_MODEL && imageReady,
        reason: id === IDEOGRAM_4_6_DEV_IMAGE_MODEL ? 'Ideogram requires the AURA adapter with local screening.' : undefined,
        runtimeRevision: readText(value, 'version'),
        weightRevision: readText(checkpoint, 'name'),
        features: {
            generation: imageReady,
            edits: features.ref_images !== false,
            layerDecomposition: imageReady,
            transformMask: resolveImageModelConfig(id).capabilities.transformMask && features.init_image === true && features.mask_image === true,
        },
    });
}

async function readDiscoveryResponse(url: string, fetchImpl: typeof fetch) {
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), 30_000);
    try {
        const response = await fetchImpl(url, { credentials: 'omit', redirect: 'error', signal: deadline.signal });
        const body: unknown = response.ok ? await response.json().catch(() => null) : null;
        return deadline.signal.aborted ? null : { response, body };
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

async function readLocalJson(url: string, fetchImpl: typeof fetch): Promise<unknown> {
    return (await readDiscoveryResponse(url, fetchImpl))?.body ?? null;
}

function readText(record: Record<string, unknown> | undefined, field: string) {
    const value = record?.[field];
    return typeof value === 'string' && value.trim() ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
