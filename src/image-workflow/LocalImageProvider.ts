import type { ImageProvider, ImageProviderRequest, ImageProviderResponse } from './ImageProvider';
import { normalizeLoopbackServerUrl } from '../autopilot/localReasoningConfig';
import { encodeProviderTransformMask } from '../editor/transformMask';
import { FLUX_2_KLEIN_4B_IMAGE_MODEL, IMAGE_MODEL_REGISTRY, QWEN_IMAGE_2_1_IMAGE_MODEL } from '../utils/openaiModels';

const CLEAR_INIT_IMAGE = ' <sd_cpp_extra_args>{"init_image":null}</sd_cpp_extra_args>';
const CAPABILITIES_PATH = '/sdcpp/v1/capabilities';
const MASK_CHECKPOINT_SLUGS = [QWEN_IMAGE_2_1_IMAGE_MODEL, FLUX_2_KLEIN_4B_IMAGE_MODEL] satisfies (keyof typeof IMAGE_MODEL_REGISTRY)[];

export type LocalServerConnectionResult =
    | { status: 'connected'; modelIds: string[] }
    | { status: 'http-error'; httpStatus: number }
    | { status: 'unreachable'; url: string };

export async function testLocalServerConnection(
    url: string,
    fetchImpl: typeof fetch = fetch,
): Promise<LocalServerConnectionResult> {
    const serverUrl = url.replace(/\/+$/, '');
    let response: Response;
    try {
        response = await fetchImpl(`${serverUrl}/v1/models`);
    } catch {
        return { status: 'unreachable', url: serverUrl };
    }

    if (!response.ok) {
        return { status: 'http-error', httpStatus: response.status };
    }

    const body: unknown = await response.json().catch(() => null);
    const data = body && typeof body === 'object' && 'data' in body ? body.data : null;
    const modelIds = Array.isArray(data) ? data.flatMap((item: unknown) => {
        if (!item || typeof item !== 'object' || !('id' in item) || typeof item.id !== 'string') return [];
        const id = item.id.trim();
        return id ? [id] : [];
    }) : [];
    return { status: 'connected', modelIds };
}

export function createLocalImageProvider(fetchImpl: typeof fetch = fetch): ImageProvider {
    async function requestImages(request: ImageProviderRequest, edit: boolean): Promise<ImageProviderResponse[]> {
        const serverUrl = request.credential.replace(/\/+$/, '');
        const redirect = normalizeLoopbackServerUrl(serverUrl) ? 'error' : undefined;
        const images = request.referenceImages ?? [];
        const endpoint = edit || images.length > 0 ? request.model.endpoints.edit : request.model.endpoints.generate;
        const url = `${serverUrl}${endpoint}`;
        const mask = edit ? request.maskImage : null;
        const prompt = endpoint === request.model.endpoints.edit && !mask ? `${request.prompt}${CLEAR_INIT_IMAGE}` : request.prompt;
        let init: RequestInit;

        if (endpoint === request.model.endpoints.edit) {
            const form = new FormData();
            form.append('model', request.model.apiModel);
            form.append('prompt', prompt);
            form.append('n', String(edit ? 1 : request.batchSize ?? 1));
            if (request.size) form.append('size', request.size);
            form.append('output_format', 'png');
            images.slice(0, 10).forEach((image) => form.append('image[]', image));
            if (mask) {
                const [source] = images;
                if (!source) throw new Error('A painted transform mask requires a source image.');
                const maskPng = await encodeProviderTransformMask({ mask, source, format: 'local-grayscale' });
                await requireLocalMaskSupport({ serverUrl, model: request.model, fetchImpl, redirect });
                form.append('mask', maskPng, 'transform-mask.png');
            }
            init = { method: 'POST', body: form };
        } else {
            init = {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model: request.model.apiModel,
                    prompt,
                    n: request.batchSize ?? 1,
                    size: request.size,
                    output_format: 'png',
                }),
            };
        }

        let response: Response;
        try {
            response = await fetchImpl(url, redirect ? { ...init, redirect } : init);
        } catch {
            throw new Error(`Could not reach the local image server at ${serverUrl}.`);
        }

        if (!response.ok) {
            const body: unknown = await response.json().catch(() => null);
            const error = body && typeof body === 'object' && 'error' in body ? body.error : null;
            const message = typeof error === 'string'
                ? error
                : error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
                    ? error.message
                    : null;
            const detail = message || `Local image server error: ${response.status}`;
            throw new Error(mask ? `The local image server rejected the painted mask edit. ${detail}` : detail);
        }

        const body: unknown = await response.json().catch(() => null);
        const data = body && typeof body === 'object' && 'data' in body ? body.data : null;
        const results = Array.isArray(data)
            ? data.map((item) => ({
                b64_json: item && typeof item === 'object' && typeof item.b64_json === 'string'
                    ? item.b64_json
                    : undefined,
            }))
            : [];
        if (mask && !results[0]?.b64_json) {
            throw new Error('The local image server returned no image for the painted mask edit.');
        }
        return results;
    }

    return {
        generate: (request) => requestImages(request, false),
        async edit(request) {
            return (await requestImages(request, true))[0] ?? {};
        },
    };
}

async function requireLocalMaskSupport({ serverUrl, model, fetchImpl, redirect }: {
    serverUrl: string;
    model: ImageProviderRequest['model'];
    fetchImpl: typeof fetch;
    redirect: RequestRedirect | undefined;
}) {
    let reachedServer = false;
    let unidentifiedModelSupportsMasks = false;
    let conflictingModel: ReturnType<typeof identifyLocalCheckpoint>;
    for (const path of [CAPABILITIES_PATH, `/upstream/${encodeURIComponent(model.apiModel)}${CAPABILITIES_PATH}`]) {
        const response = await fetchImpl(`${serverUrl}${path}`, { redirect }).catch(() => null);
        if (!response) continue;
        reachedServer = true;
        if (!response.ok) continue;
        const capabilities: unknown = await response.json().catch(() => null);
        if (!capabilities || typeof capabilities !== 'object' || !('features' in capabilities)) continue;
        const { features } = capabilities;
        if (features && typeof features === 'object'
            && 'mask_image' in features && features.mask_image === true
            && 'init_image' in features && features.init_image === true) {
            const reportedModel = identifyLocalCheckpoint(capabilities);
            if (reportedModel === model.apiModel) return;
            if (reportedModel) conflictingModel = reportedModel;
            else unidentifiedModelSupportsMasks = true;
        }
    }

    if (!reachedServer) throw new Error(`Could not reach the local image server at ${serverUrl}.`);
    if (conflictingModel) {
        throw new Error(`The local image server reports ${IMAGE_MODEL_REGISTRY[conflictingModel].label}, but ${model.label} is selected. Check your local server URL and llama-swap model routing.`);
    }
    if (unidentifiedModelSupportsMasks) return;
    throw new Error(`Painted masks for ${model.label} require the stable-diffusion.cpp server from scripts/local-image-server.sh. Check your local server URL and llama-swap model routing.`);
}

function identifyLocalCheckpoint(capabilities: object) {
    const checkpoint = 'model' in capabilities ? capabilities.model : null;
    if (!checkpoint || typeof checkpoint !== 'object' || !('name' in checkpoint) || typeof checkpoint.name !== 'string') return undefined;

    const modelName = checkpoint.name.toLowerCase().replace(/[^a-z0-9]/g, '');
    return MASK_CHECKPOINT_SLUGS.find((slug) => modelName.startsWith(slug.replace(/[^a-z0-9]/g, '')));
}
