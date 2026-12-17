import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    discoverLocalImageModel,
    discoverLocalImageModels,
    type LocalImageModelRoute,
    type LocalImageModelsResult,
} from '../local-images/LocalImageCapabilities';
import {
    FLUX_2_KLEIN_4B_IMAGE_MODEL,
    FLUX_3_IMAGE_KLEIN_IMAGE_MODEL,
    IDEOGRAM_4_6_DEV_IMAGE_MODEL,
    getImageModelLabel,
    isLocalImageModelSlug,
    type ImageModelSlug,
    type LocalImageModelSlug,
} from '../utils/openaiModels';

export function useLocalImageModels(url: string | null) {
    const [catalog, setCatalog] = useState<{ url: string; result: LocalImageModelsResult }>();
    const requestId = useRef(0);
    const refresh = useCallback((url: string, signal?: AbortSignal) => {
        const id = ++requestId.current;
        return discoverLocalImageModels(url, (input, init) => fetch(input, { ...init, signal })).then((result) => {
            if (id === requestId.current && !signal?.aborted) setCatalog({ url, result });
            return result;
        });
    }, []);

    useEffect(() => {
        if (!url) return;
        const controller = new AbortController();
        void refresh(url, controller.signal);
        return () => controller.abort();
    }, [url, refresh]);

    const result = catalog?.url === url ? catalog.result : undefined;
    return {
        models: result ? result.status === 'connected' ? result.models : [] : undefined,
        refresh,
    };
}

type RouteResult = { status: 'resolved'; route: LocalImageModelRoute } | { status: 'error'; message: string };
type RouteState = RouteResult | { status: 'idle' } | { status: 'checking'; message: string };

export function useLocalImageModelRoute({
    credential,
    model,
    active = true,
}: {
    credential: string | null;
    model: ImageModelSlug | null;
    active?: boolean;
}): RouteState {
    const request = useMemo<{ credential: string; model: LocalImageModelSlug } | null>(() => active && credential && isLocalImageModelSlug(model)
        ? { credential, model }
        : null, [active, credential, model]);
    const [loaded, setLoaded] = useState<{ request: typeof request; result: RouteResult }>();

    useEffect(() => {
        if (!request) return;
        const controller = new AbortController();
        const { signal } = controller;
        const fetchRoute: typeof fetch = (input, init) => fetch(input, {
            ...init,
            signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
        });
        void discoverLocalImageModel(request.credential, request.model, fetchRoute, signal)
            .then((route) => {
                if (signal.aborted) return;
                setLoaded({ request, result: route
                    ? { status: 'resolved', route }
                    : { status: 'error', message: `${getImageModelLabel(request.model)} is unavailable on the configured local image server.` } });
            }).catch((error: unknown) => {
                if (!signal.aborted) setLoaded({ request, result: {
                    status: 'error',
                    message: error instanceof Error ? error.message : 'The selected model route could not be checked.',
                } });
            });
        return () => controller.abort();
    }, [request]);

    if (!request) return { status: 'idle' };
    return loaded?.request === request ? loaded.result : {
        status: 'checking',
        message: request.model === IDEOGRAM_4_6_DEV_IMAGE_MODEL
            ? 'Waiting for Ideogram and local safety checks to be ready…'
            : 'Checking model runtime…',
    };
}

export function isPreferredLocalFlux(
    model: ImageModelSlug,
    models: readonly LocalImageModelRoute[] | undefined,
    operation: 'generation' | 'edits',
) {
    return model === FLUX_3_IMAGE_KLEIN_IMAGE_MODEL && !!models
        && [FLUX_2_KLEIN_4B_IMAGE_MODEL, FLUX_3_IMAGE_KLEIN_IMAGE_MODEL].every((id) =>
            models.some((route) => route.id === id && route.ready !== false && route.features[operation]));
}
