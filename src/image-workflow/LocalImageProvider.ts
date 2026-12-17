import type { ImageProvider, ImageProviderRequest, ImageProviderResponse } from './ImageProvider';
import { normalizeLoopbackServerUrl } from '../autopilot/localReasoningConfig';
import { encodeProviderTransformMask } from '../editor/transformMask';
import { fileToDataURL } from '../utils/file';
import {
    IDEOGRAM_4_6_DEV_IMAGE_MODEL,
    IMAGE_MODEL_REGISTRY,
    isLocalImageModelSlug,
    isNewLocalImageModelSlug,
    type NewLocalImageModelSlug,
} from '../utils/openaiModels';
import {
    discoverLocalImageModel,
    IDEOGRAM_LOADING_REASON,
    identifyNativeCheckpoint,
    NATIVE_CAPABILITIES_PATH,
    upstreamModelPrefix,
    waitForIdeogram,
    type LocalImageModelRoute,
} from '../local-images/LocalImageCapabilities';
import { decomposeLocalImage, readLocalImageError, runNativeImageJob } from '../local-images/LocalNativeJobs';
import { readNativeImageParameters } from '../local-images/LocalImagePng';
import { prepareLocalImageRequest, requireReplayRuntime } from '../local-images/LocalImageRequest';
import { isSeed, validSamplingSteps, parseLocalImageActualParameters, readStringList, type LocalImageReplay, type LocalImageRun } from '../local-images/LocalImageRun';
import { IMAGE_MODEL_CONTROL_FACTS } from '../image-models/ImageModelControls';

export { discoverLocalImageModel, discoverLocalImageModels, testLocalServerConnection, type LocalImageModelRoute, type LocalServerConnectionResult } from '../local-images/LocalImageCapabilities';

const EXTRA_ARGS_TAG = 'sd_cpp_extra_args';

export function createLocalImageProvider(fetchImpl: typeof fetch = fetch): ImageProvider {
    async function requestImages(request: ImageProviderRequest, edit: boolean): Promise<ImageProviderResponse[]> {
        if (!validSamplingSteps(request.local?.options?.steps)) throw new Error('Choose a whole number of steps from 1 to 100.');
        const { slug } = request.model;
        return isNewLocalImageModelSlug(slug) ? requestNewImages(request, slug, edit) : requestLegacyImages(request, edit);
    }

    async function requestLegacyImages(request: ImageProviderRequest, edit: boolean): Promise<ImageProviderResponse[]> {
        const serverUrl = request.credential.replace(/\/+$/, '');
        const redirect = normalizeLoopbackServerUrl(serverUrl) ? 'error' : undefined;
        const images = (request.referenceImages ?? []).slice(0, 10);
        const referenceEdit = edit || images.length > 0;
        const mask = edit ? request.maskImage : null;
        const steps = request.local?.options?.steps;
        const prompt = (referenceEdit && !mask) || steps !== undefined
            ? addNativeArguments(request.prompt, { ...(referenceEdit && !mask ? { init_image: null } : {}), ...nativeSteps(steps) })
            : request.prompt;
        let maskPng: Blob | undefined;
        if (mask) {
            const [source] = images;
            if (!source) throw new Error('A painted transform mask requires a source image.');
            maskPng = await encodeProviderTransformMask({ mask, source, format: 'local-grayscale' });
            await requireLegacyMaskSupport({ serverUrl, model: request.model, fetchImpl, redirect });
        }

        const url = `${serverUrl}${referenceEdit ? request.model.endpoints.edit : request.model.endpoints.generate}`;
        const init = buildOpenAiRequest({
            model: request.model.apiModel,
            prompt,
            n: edit ? 1 : request.batchSize ?? 1,
            size: request.size,
            images,
            referenceEdit,
            maskPng,
        });
        const data = await fetchOpenAiImages(url, init, serverUrl, redirect ? { redirect } : {}, { hasMask: Boolean(mask) });
        const model = request.model.slug;
        const results = data.map((item): ImageProviderResponse => {
            const image = readOpenAiImage(item);
            if (steps === undefined || !image.b64_json || !isLocalImageModelSlug(model)) return image;
            const { actual } = readNativeImageParameters(image.b64_json, isRecord(item) && typeof item.generation_info === 'string' ? item.generation_info : undefined);
            return {
                ...image,
                localRun: {
                    model, runtime: 'sdcpp', originalPrompt: request.local?.originalPrompt ?? request.prompt,
                    effectiveCaption: request.prompt, options: { steps }, actual,
                },
            };
        });
        if (mask && !results[0]?.b64_json) throw new Error('The local image server returned no image for the painted mask edit.');
        return results;
    }

    async function requestNewImages(request: ImageProviderRequest, slug: NewLocalImageModelSlug, edit: boolean): Promise<ImageProviderResponse[]> {
        const images = request.referenceImages ?? [];
        const referenceEdit = edit || images.length > 0;
        const mask = edit ? request.maskImage : null;
        const maxReferences = IMAGE_MODEL_CONTROL_FACTS[slug].referenceLimit;
        if (maxReferences !== null && images.length > maxReferences) {
            throw new Error(`${request.model.label} accepts at most ${maxReferences} reference images for this operation. This request has ${images.length}.`);
        }

        const serverUrl = slug === IDEOGRAM_4_6_DEV_IMAGE_MODEL
            ? normalizeLoopbackServerUrl(request.credential)
            : request.credential.replace(/\/+$/, '');
        if (serverUrl === null) throw new Error('Configure a loopback Local server URL in Settings to use Ideogram.');
        const signal = request.local?.nativeJob?.signal;
        const route = await discoverLocalImageModel(serverUrl, slug, fetchImpl, signal);
        if (!route || route.ready === false) {
            throw new Error(route?.reason || `${request.model.label} is unavailable. Check its weights and Local server in Settings.`);
        }
        if (referenceEdit ? !route.features.edits : !route.features.generation) {
            throw new Error(`${request.model.label} does not support ${referenceEdit ? 'reference edits' : 'generation'} on the selected runtime.`);
        }
        if (mask && !route.features.transformMask) {
            throw new Error(`The selected ${request.model.label} runtime has no verified painted-mask route.`);
        }

        const prepared = await prepareLocalImageRequest({ request, model: slug, route, referenceEdit, fetchImpl });
        const n = edit ? 1 : request.batchSize ?? 1;
        if (slug === IDEOGRAM_4_6_DEV_IMAGE_MODEL) {
            const { promptMode, captionValidation, snapback, steps, guidanceScale, negativePrompt, mu, std, alpha, adapter } = prepared.options;
            const url = `${serverUrl}${referenceEdit ? request.model.endpoints.edit : request.model.endpoints.generate}`;
            const data = await fetchOpenAiImages(url, buildOpenAiRequest({
                model: request.model.apiModel,
                prompt: request.prompt,
                n,
                size: prepared.size,
                seed: prepared.seed,
                images,
                referenceEdit,
                auraSettings: {
                    promptMode, captionValidation, snapback, steps, guidanceScale, negativePrompt, mu, std, alpha, adapter,
                    runtime: route.runtime,
                    runtimeRevision: route.runtimeRevision,
                    weightRevision: route.weightRevision,
                    effectiveCaption: request.local?.replay?.effectiveCaption,
                },
            }), serverUrl, { credentials: 'omit', redirect: 'error', signal }, { ideogram: route });
            return data.map((item) => readAdapterImage(item, prepared, route, request.local?.replay));
        }

        const seed = prepared.seed ?? crypto.getRandomValues(new Uint32Array(1))[0] % 0x7ffffff0;
        const useNativeBody = prepared.structured || prepared.caption.includes(`<${EXTRA_ARGS_TAG}>`) || Boolean(mask);
        let data: unknown[];
        if (useNativeBody) {
            const [source] = images;
            if (mask && !source) throw new Error('A painted transform mask requires a source image.');
            const refs = await Promise.all(images.map((image) => fileToDataURL(image)));
            const maskPng = mask && source ? await encodeProviderTransformMask({ mask, source, format: 'local-grayscale' }) : undefined;
            data = await runNativeImageJob({
                ...request.local?.nativeJob,
                serverUrl,
                route,
                body: {
                    prompt: prepared.caption,
                    ...prepared.dimensions,
                    ...nativeSteps(prepared.options.steps),
                    seed,
                    batch_count: n,
                    output_format: 'png',
                    ...(refs.length ? { ref_images: refs } : {}),
                    ...(maskPng ? { init_image: refs[0], mask_image: await fileToDataURL(maskPng) } : {}),
                },
                fetchImpl,
            });
        } else {
            const url = `${serverUrl}${referenceEdit ? request.model.endpoints.edit : request.model.endpoints.generate}`;
            data = await fetchOpenAiImages(url, buildOpenAiRequest({
                model: request.model.apiModel,
                prompt: addNativeArguments(prepared.caption, { seed, ...nativeSteps(prepared.options.steps) }),
                n,
                size: prepared.size,
                images,
                referenceEdit,
            }), serverUrl, { credentials: 'omit', redirect: 'error' });
        }

        return positionNativeImages(data, n, seed, prepared, route);
    }

    async function fetchOpenAiImages(url: string, init: RequestInit, serverUrl: string, network: RequestInit,
        { hasMask, ideogram }: { hasMask?: boolean; ideogram?: LocalImageModelRoute } = {}): Promise<unknown[]> {
        const response = await fetchImpl(url, { ...init, ...network }).catch(() => {
            network.signal?.throwIfAborted();
            throw new Error(`Could not reach the local image server at ${serverUrl}.`);
        });
        const body: unknown = await response.json().catch(() => null);
        if (!response.ok) {
            // A swap after discovery can restart the adapter. Only this rejection precedes inference.
            if (ideogram && response.status === 503 && readLocalImageError(body) === IDEOGRAM_LOADING_REASON) {
                await waitForIdeogram(serverUrl, ideogram.routing, fetchImpl, network.signal ?? undefined);
                network.signal?.throwIfAborted();
                return fetchOpenAiImages(url, init, serverUrl, network);
            }
            const detail = readLocalImageError(body) ?? `Local image server error: ${response.status}`;
            throw new Error(hasMask ? `The local image server rejected the painted mask edit. ${detail}` : detail);
        }
        return isRecord(body) && Array.isArray(body.data) ? body.data : [];
    }

    return {
        generate: (request) => requestImages(request, false),
        async edit(request) {
            return (await requestImages(request, true))[0] ?? {};
        },
        decompose: (input) => decomposeLocalImage(input, fetchImpl),
    };
}

function nativeSteps(steps?: number) {
    return steps === undefined ? {} : { sample_params: { sample_steps: steps } };
}

function addNativeArguments(prompt: string, args: object) {
    return `${prompt} <${EXTRA_ARGS_TAG}>${JSON.stringify(args)}</${EXTRA_ARGS_TAG}>`;
}

function buildOpenAiRequest({ model, prompt, n, size, seed, images, referenceEdit, maskPng, auraSettings }: {
    model: string;
    prompt: string;
    n: number;
    size?: string;
    seed?: number;
    images: File[];
    referenceEdit: boolean;
    maskPng?: Blob;
    auraSettings?: object;
}): RequestInit {
    if (!referenceEdit) {
        return {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, prompt, n, size, seed, output_format: 'png', aura_settings: auraSettings }),
        };
    }

    const form = new FormData();
    form.append('model', model);
    form.append('prompt', prompt);
    form.append('n', String(n));
    if (size) form.append('size', size);
    if (seed !== undefined) form.append('seed', String(seed));
    if (auraSettings) form.append('aura_settings', JSON.stringify(auraSettings));
    form.append('output_format', 'png');
    images.forEach((image) => form.append('image[]', image));
    if (maskPng) form.append('mask', maskPng, 'transform-mask.png');
    return { method: 'POST', body: form };
}

type PreparedLocalRequest = Awaited<ReturnType<typeof prepareLocalImageRequest>>;

function readAdapterImage(item: unknown, prepared: PreparedLocalRequest, route: LocalImageModelRoute, replay?: LocalImageReplay): ImageProviderResponse {
    const image = readOpenAiImage(item);
    const metadata = isRecord(item) && isRecord(item.aura_metadata) ? item.aura_metadata : null;
    const caption = typeof metadata?.effectiveCaption === 'string' ? metadata.effectiveCaption : undefined;
    const runtime = typeof metadata?.runtime === 'string' && metadata.runtime.trim() ? metadata.runtime : undefined;
    if (image.b64_json && (caption === undefined || !runtime)) {
        return { error: 'The Ideogram adapter returned an image without its caption and runtime metadata.' };
    }
    if (!metadata) return image;
    const identity = {
        runtime: runtime ?? route.runtime,
        runtimeRevision: typeof metadata.runtimeRevision === 'string' ? metadata.runtimeRevision : runtime ? undefined : route.runtimeRevision,
        weightRevision: typeof metadata.weightRevision === 'string' ? metadata.weightRevision : runtime ? undefined : route.weightRevision,
    };
    if (replay) {
        try {
            requireReplayRuntime(identity, replay);
        } catch (error) {
            return { error: error instanceof Error ? error.message : 'The Ideogram runtime changed during replay.' };
        }
    }

    const actual = parseLocalImageActualParameters(metadata) ?? {};
    const warnings = readStringList(metadata.warnings);
    const seed = isSeed(metadata.seed) ? metadata.seed : undefined;
    if (!image.b64_json && caption === undefined && !runtime && seed === undefined && !warnings.length && !Object.keys(actual).length) return image;
    const localRun: LocalImageRun = {
        model: route.id,
        ...identity,
        originalPrompt: prepared.originalPrompt,
        effectiveCaption: caption ?? replay?.effectiveCaption ?? '',
        options: prepared.options,
        actual,
        ...(seed !== undefined ? { seed } : {}),
        ...(warnings.length ? { warnings } : {}),
    };
    return { ...image, ...(image.b64_json && actual.width && actual.height ? { size: `${actual.width}x${actual.height}` } : {}), localRun };
}

function positionNativeImages(data: unknown[], n: number, requestedSeed: number, prepared: PreparedLocalRequest, route: LocalImageModelRoute): ImageProviderResponse[] {
    const results: ImageProviderResponse[] = Array.from({ length: n }, () => ({ error: 'The runtime did not return this image.' }));
    data.forEach((item, index) => {
        if (index >= n) return;
        const image = readOpenAiImage(item);
        if (!image.b64_json) {
            results[index] = image;
            return;
        }
        const { actual, seed } = readNativeImageParameters(image.b64_json, isRecord(item) && typeof item.generation_info === 'string' ? item.generation_info : undefined);
        const trueIndex = seed === undefined ? index : seed - requestedSeed;
        const slot = trueIndex >= 0 && trueIndex < n ? trueIndex : index;
        results[slot] = {
            ...image,
            ...(actual.width && actual.height ? { size: `${actual.width}x${actual.height}` } : {}),
            localRun: {
                model: route.id,
                runtime: route.runtime,
                runtimeRevision: route.runtimeRevision,
                weightRevision: route.weightRevision,
                originalPrompt: prepared.originalPrompt,
                effectiveCaption: prepared.caption,
                options: { ...prepared.options, seed: requestedSeed },
                actual,
                ...(seed !== undefined ? { seed } : {}),
            },
        };
    });
    return results;
}

function readOpenAiImage(item: unknown): ImageProviderResponse {
    if (!isRecord(item)) return {};
    return {
        b64_json: typeof item.b64_json === 'string' && item.b64_json ? item.b64_json : undefined,
        error: readLocalImageError(item),
    };
}

async function requireLegacyMaskSupport({ serverUrl, model, fetchImpl, redirect }: {
    serverUrl: string;
    model: ImageProviderRequest['model'];
    fetchImpl: typeof fetch;
    redirect: RequestRedirect | undefined;
}) {
    let reachedServer = false;
    let unidentifiedModelSupportsMasks = false;
    let conflictingModel: ReturnType<typeof identifyNativeCheckpoint>;
    for (const path of [NATIVE_CAPABILITIES_PATH, `${upstreamModelPrefix(model.apiModel)}${NATIVE_CAPABILITIES_PATH}`]) {
        const response = await fetchImpl(`${serverUrl}${path}`, { redirect }).catch(() => null);
        if (!response) continue;
        reachedServer = true;
        if (!response.ok) continue;
        const capabilities: unknown = await response.json().catch(() => null);
        if (!isRecord(capabilities) || !isRecord(capabilities.features)) continue;
        const { features } = capabilities;
        if (features.mask_image === true && features.init_image === true) {
            const reportedModel = identifyNativeCheckpoint(capabilities);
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

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
