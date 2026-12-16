import { fileToDataURL } from '../utils/file';
import { QWEN_IMAGE_LAYERED_IMAGE_MODEL } from '../utils/openaiModels';
import { validSamplingSteps, type LocalImageRun } from './LocalImageRun';
import { discoverLocalImageModel, upstreamModelPrefix, type LocalImageModelRoute } from './LocalImageCapabilities';
import { readLocalPng } from './LocalImagePng';

export const QWEN_LAYER_COUNTS = [2, 3, 4, 5, 6, 7, 8] as const;

export interface DecomposeImageInput {
    credential: string;
    sourceImage: Blob;
    sourceDimensions: { width: number; height: number };
    layerCount: number;
    steps?: number;
    signal?: AbortSignal;
}

export interface DecomposeImageResult {
    layers: string[];
    reconstruction: string;
    localRun?: LocalImageRun;
}

export async function decomposeLocalImage(input: DecomposeImageInput, fetchImpl: typeof fetch): Promise<DecomposeImageResult> {
    if (!QWEN_LAYER_COUNTS.some((count) => count === input.layerCount)) throw new Error('Choose between two and eight layers.');
    if (!validSamplingSteps(input.steps)) throw new Error('Choose a whole number of steps from 1 to 100.');
    const { width, height } = input.sourceDimensions;
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        throw new Error('The image to decompose needs valid dimensions.');
    }
    input.signal?.throwIfAborted();

    const route = await discoverLocalImageModel(input.credential, QWEN_IMAGE_LAYERED_IMAGE_MODEL, fetchImpl);
    if (!route || route.ready === false || !route.features.layerDecomposition) {
        throw new Error(route?.reason || 'Qwen-Image-Layered is unavailable. Check its weights and Local server in Settings.');
    }

    const snap = (edge: number) => Math.round(edge / 32) * 32;
    const edge = 320;
    const requestedWidth = Math.max(64, snap(edge * Math.sqrt(width / height)));
    const requestedHeight = Math.max(64, snap(edge * Math.sqrt(height / width)));
    if (requestedWidth > 4096 || requestedHeight > 4096) throw new Error(`This image is too narrow for the ${edge}-pixel Qwen-Image-Layered bucket.`);

    const image = await fileToDataURL(input.sourceImage);
    const guidanceScale = 2.5;
    const response = await runNativeImageJob({
        serverUrl: input.credential,
        route,
        body: {
            width: requestedWidth,
            height: requestedHeight,
            batch_count: 1,
            qwen_image_layers: input.layerCount,
            ref_images: [image],
            sample_params: { sample_method: 'euler', sample_steps: input.steps, flow_shift: 1, guidance: { txt_cfg: guidanceScale } },
            output_format: 'png',
        },
        fetchImpl,
        signal: input.signal,
    });

    if (response.length !== input.layerCount + 1) throw new Error('Qwen-Image-Layered returned an incomplete layer sequence.');
    const parts = response.map((result, index) => {
        const png = readLocalPng(result.b64_json);
        if (!png || (index > 0 && !png.hasAlpha) || png.width !== requestedWidth || png.height !== requestedHeight) {
            throw new Error('Qwen-Image-Layered returned invalid layer PNGs. The composition was kept.');
        }
        return { url: `data:image/png;base64,${result.b64_json}`, width: png.width, height: png.height };
    });
    const [reconstruction, ...layerPngs] = parts;
    const layers = layerPngs.map(({ url }) => url);
    return {
        reconstruction: reconstruction.url,
        layers,
        localRun: {
            model: route.id,
            runtime: route.runtime,
            runtimeRevision: route.runtimeRevision,
            weightRevision: route.weightRevision,
            originalPrompt: '',
            effectiveCaption: '',
            options: { width: requestedWidth, height: requestedHeight, guidanceScale, steps: input.steps },
            actual: { width: reconstruction.width, height: reconstruction.height, layerCount: layers.length },
        },
    };
}

export interface NativeJobImage {
    b64_json: string;
    generation_info?: string;
}

export interface NativeJobControl {
    signal?: AbortSignal;
    onStart?: () => void;
    onCancelled?: () => void;
}

export async function runNativeImageJob({ serverUrl, route, body, fetchImpl, signal, onStart, onCancelled }: NativeJobControl & {
    serverUrl: string;
    route: LocalImageModelRoute;
    body: object;
    fetchImpl: typeof fetch;
}): Promise<NativeJobImage[]> {
    const prefix = route.routing === 'llama-swap' ? upstreamModelPrefix(route.id) : '';
    const api = `${serverUrl.replace(/\/+$/, '')}${prefix}/sdcpp/v1`;
    const timeout = new Error('The local image request timed out. The Local server did not confirm cancellation and may still be generating.');
    const request = async (path: string, timeoutMs: number, init: RequestInit): Promise<unknown> => {
        const deadline = new AbortController();
        const timer = setTimeout(() => deadline.abort(timeout), timeoutMs);
        const requestSignal = init.signal ? AbortSignal.any([init.signal, deadline.signal]) : deadline.signal;
        try {
            const response = await fetchImpl(`${api}${path}`, {
                ...init, credentials: 'omit', redirect: 'error', signal: requestSignal,
            }).catch(() => null);
            const result: unknown = await response?.json().catch(() => null);
            requestSignal.throwIfAborted();
            if (!response) throw new Error(`Could not reach the local image server at ${serverUrl}.`);
            if (!response.ok) throw new Error(readLocalImageError(result) ?? `Local image job failed with HTTP ${response.status}.`);
            return result;
        } finally {
            clearTimeout(timer);
        }
    };

    signal?.throwIfAborted();
    onStart?.();
    // Keep the acknowledgement alive after Stop so a late job ID can still be cancelled.
    const queued = await request('/img_gen', 120_000, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    if (!isRecord(queued) || typeof queued.id !== 'string' || !/^[a-z0-9_-]+$/i.test(queued.id)) {
        throw new Error('The local image server returned an invalid job ID.');
    }

    const jobPath = `/jobs/${encodeURIComponent(queued.id)}`;
    try {
        for (;;) {
            signal?.throwIfAborted();
            const job = await request(jobPath, 30_000, { signal });
            const status = isRecord(job) ? job.status : null;
            if (isRecord(job) && status === 'completed') return readJobImages(job.result);
            if (isRecord(job) && (status === 'failed' || status === 'cancelled')) {
                throw new Error(readLocalImageError(job) ?? `The local image job was ${status}.`);
            }
            if (status !== 'queued' && status !== 'generating') throw new Error('The local image server returned an invalid job status.');
            await waitForNextPoll(signal);
        }
    } catch (error) {
        if (signal?.aborted || error === timeout) {
            const confirmation = await request(`${jobPath}/cancel`, 5_000, { method: 'POST' }).catch(() => null);
            if (isRecord(confirmation) && confirmation.status === 'cancelled') {
                if (signal?.aborted) onCancelled?.();
                else throw new Error('The local image request timed out. The Local server cancelled the job.');
            }
        }
        throw error;
    }
}

export function readLocalImageError(value: unknown): string | undefined {
    if (!isRecord(value)) return typeof value === 'string' && value.trim() ? value : undefined;
    if (isRecord(value.error) && typeof value.error.message === 'string') return value.error.message;
    if (typeof value.message === 'string') return value.message;
    return typeof value.error === 'string' ? value.error : undefined;
}

function readJobImages(value: unknown): NativeJobImage[] {
    if (!isRecord(value) || !Array.isArray(value.images) || value.images.length === 0) {
        throw new Error('The completed local image job did not return any PNGs.');
    }
    return value.images.map((image: unknown, index) => {
        if (!isRecord(image) || image.index !== index || typeof image.b64_json !== 'string' || !image.b64_json) {
            throw new Error('The completed local image job returned an invalid image sequence.');
        }
        return {
            b64_json: image.b64_json,
            ...(typeof image.generation_info === 'string' ? { generation_info: image.generation_info } : {}),
        };
    });
}

function waitForNextPoll(signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
            reject(signal.reason);
            return;
        }
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal?.reason);
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, 500);
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
