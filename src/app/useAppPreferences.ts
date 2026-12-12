import { useCallback, useEffect, useMemo } from 'react';
import { parseLocalReasoningConfig, type LocalReasoningConfig } from '../autopilot/localReasoningConfig';
import { useLocalStorage } from '../hooks/useLocalStorage';
import type { Provider } from '../utils/openaiModels';
import { LOCAL_SERVER_URL_STORAGE_KEY, PROVIDER_API_KEY_STORAGE_KEYS, createProviderCredentialResolver, normalizeLocalServerUrl, normalizeProviderApiKey } from './providerKeys';
import type { AppView } from './types';

export function useAppPreferences() {
    const [currentView, setCurrentView] = useLocalStorage<AppView>('aura_current_view', 'generate');
    const [storedApiKey, setApiKey] = useLocalStorage<unknown>(PROVIDER_API_KEY_STORAGE_KEYS.openai, '');
    const [storedGoogleApiKey, setGoogleApiKey] = useLocalStorage<unknown>(PROVIDER_API_KEY_STORAGE_KEYS.google, '');
    const apiKey = normalizeProviderApiKey(storedApiKey);
    const googleApiKey = normalizeProviderApiKey(storedGoogleApiKey);
    const [localServerUrl, setLocalServerUrl] = useLocalStorage<string>(LOCAL_SERVER_URL_STORAGE_KEY, '');
    const [storedLocalReasoning, updateLocalReasoning] = useLocalStorage<LocalReasoningConfig | null>('aura_local_reasoning', null);
    const localReasoning = useMemo(() => parseLocalReasoningConfig(storedLocalReasoning), [storedLocalReasoning]);
    const [completionNotificationsEnabled, setCompletionNotificationsEnabled] = useLocalStorage('aura_completion_notifications_enabled', false);
    const providerCredentialResolver = useMemo(() => createProviderCredentialResolver({
        openai: apiKey,
        google: googleApiKey,
        local: localServerUrl,
    }), [apiKey, googleApiKey, localServerUrl]);

    useEffect(() => {
        if (!apiKey && localStorage.getItem(PROVIDER_API_KEY_STORAGE_KEYS.openai) === null) {
            const legacyKey = localStorage.getItem('openai_api_key');
            if (legacyKey) {
                setApiKey(legacyKey);
                if (localStorage.getItem(PROVIDER_API_KEY_STORAGE_KEYS.openai) === JSON.stringify(legacyKey)) {
                    localStorage.removeItem('openai_api_key');
                }
            }
        }
    }, [apiKey, setApiKey]);

    const changeView = useCallback((view: AppView) => {
        setCurrentView(view);
    }, [setCurrentView]);

    const updateApiKey = useCallback((key: string) => {
        localStorage.removeItem('openai_api_key');
        setApiKey(key);
    }, [setApiKey]);

    const updateGoogleApiKey = useCallback((key: string) => {
        setGoogleApiKey(key);
    }, [setGoogleApiKey]);

    const updateLocalServerUrl = useCallback((url: string) => {
        const normalized = normalizeLocalServerUrl(url);
        if (!url.trim() || normalized) setLocalServerUrl(normalized ?? '');
    }, [setLocalServerUrl]);

    const updateCompletionNotificationsEnabled = useCallback((enabled: boolean) => {
        setCompletionNotificationsEnabled(enabled);
    }, [setCompletionNotificationsEnabled]);

    const getCredential = useCallback((provider: Provider) => {
        return providerCredentialResolver.getCredential(provider);
    }, [providerCredentialResolver]);

    return {
        currentView,
        apiKey,
        googleApiKey,
        localServerUrl,
        localReasoning,
        completionNotificationsEnabled,
        changeView,
        getCredential,
        updateApiKey,
        updateGoogleApiKey,
        updateLocalServerUrl,
        updateLocalReasoning,
        updateCompletionNotificationsEnabled,
    };
}
