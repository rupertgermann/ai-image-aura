import { LOCAL_PROVIDER, type Provider } from '../utils/openaiModels';

export type ApiKeyProvider = Exclude<Provider, typeof LOCAL_PROVIDER>;
const LEGACY_OPENAI_KEY = 'openai_api_key';
export const PROVIDER_API_KEY_STORAGE_KEYS: Record<ApiKeyProvider, string> = {
    openai: 'aura_openapi_key',
    google: 'aura_google_api_key',
};
export const LOCAL_SERVER_URL_STORAGE_KEY = 'aura_local_server_url';

export type ProviderCredentialSet = Record<Provider, string | null | undefined>;

export function createProviderCredentialResolver(credentials: ProviderCredentialSet) {
    return {
        getCredential(provider: Provider) {
            return provider === LOCAL_PROVIDER
                ? normalizeLocalServerUrl(credentials.local)
                : normalizeProviderApiKey(credentials[provider]);
        },
    };
}

export function readProviderApiKey(provider: ApiKeyProvider, storage: Pick<Storage, 'getItem'> = localStorage) {
    const rawValue = storage.getItem(PROVIDER_API_KEY_STORAGE_KEYS[provider]);

    if (rawValue === null) {
        return provider === 'openai' ? normalizeProviderApiKey(storage.getItem(LEGACY_OPENAI_KEY)) : null;
    }

    try {
        return normalizeProviderApiKey(JSON.parse(rawValue));
    } catch {
        return normalizeProviderApiKey(rawValue);
    }
}

function persistKey(storageKey: string, key: string | null) {
    const value = key === null ? null : JSON.stringify(key);
    if (localStorage.getItem(storageKey) === value) return;
    if (value === null) localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, value);
    if (localStorage.getItem(storageKey) !== value) throw new Error('Browser storage did not persist the change.');
}

export function migrateLegacyOpenAIKey() {
    const current = PROVIDER_API_KEY_STORAGE_KEYS.openai;
    const legacy = localStorage.getItem(LEGACY_OPENAI_KEY);
    if (!legacy || localStorage.getItem(current) !== null) return;

    // Confirm the new copy before deleting the only stored credential.
    persistKey(current, legacy);
    persistKey(LEGACY_OPENAI_KEY, null);
}

export function writeProviderApiKey(provider: ApiKeyProvider, key: string) {
    if (provider === 'openai') {
        if (key) migrateLegacyOpenAIKey();
        // Clear any leftover fallback before changing the active key.
        persistKey(LEGACY_OPENAI_KEY, null);
    }
    persistKey(PROVIDER_API_KEY_STORAGE_KEYS[provider], key || null);
}

export function normalizeLocalServerUrl(value: string | null | undefined) {
    const url = value?.trim().replace(/\/+$/, '') ?? '';
    if (!/^https?:\/\//i.test(url)) return null;

    try {
        const parsed = new URL(url);
        return parsed.hostname && !parsed.search && !parsed.hash ? url : null;
    } catch {
        return null;
    }
}

export function normalizeProviderApiKey(value: unknown) {
    return typeof value === 'string' ? value.trim() || null : null;
}
