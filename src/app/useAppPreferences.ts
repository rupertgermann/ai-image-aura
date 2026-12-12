import { useCallback, useEffect, useMemo, useState } from 'react';
import { parseLocalReasoningConfig, type LocalReasoningConfig } from '../autopilot/localReasoningConfig';
import { useLocalStorage } from '../hooks/useLocalStorage';
import type { Provider } from '../utils/openaiModels';
import {
    type ApiKeyProvider, LOCAL_SERVER_URL_STORAGE_KEY, createProviderCredentialResolver,
    migrateLegacyOpenAIKey, normalizeLocalServerUrl, readProviderApiKey, writeProviderApiKey,
} from './providerKeys';
import type { AppView } from './types';

function useProviderApiKey(provider: ApiKeyProvider) {
    const [apiKey, setApiKey] = useState(() => {
        try {
            return readProviderApiKey(provider);
        } catch {
            return null;
        }
    });
    const saveKey = useCallback((key: string) => {
        try {
            writeProviderApiKey(provider, key);
        } catch {
            return false;
        }
        setApiKey(key || null);
        return true;
    }, [provider]);

    return [apiKey, saveKey] as const;
}

export function useAppPreferences() {
    const [currentView, setCurrentView] = useLocalStorage<AppView>('aura_current_view', 'generate');
    const [apiKey, updateApiKey] = useProviderApiKey('openai');
    const [googleApiKey, updateGoogleApiKey] = useProviderApiKey('google');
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
        try {
            migrateLegacyOpenAIKey();
        } catch {
            // The legacy key is still readable. Settings can retry the operation.
        }
    }, []);

    const changeView = useCallback((view: AppView) => {
        setCurrentView(view);
    }, [setCurrentView]);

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
