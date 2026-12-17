import React, { useState } from 'react';
import Presence from '../components/Presence';
import ProjectLinks from '../components/ProjectLinks';
import { Key, Save, CheckCircle2, ShieldCheck, Bell, Server } from 'lucide-react';
import { normalizeLocalServerUrl } from '../app/providerKeys';
import { isPreferredLocalFlux, useLocalImageModelRoute } from '../app/useLocalImageModels';
import { normalizeLocalReasoningBaseUrl, parseLocalReasoningConfig, type LocalReasoningConfig } from '../autopilot/localReasoningConfig';
import { testLocalReasoningConnection, type LocalReasoningCatalog } from '../autopilot/localReasoningModels';
import { discoverLocalImageModels, miniMaxEnabled, setMiniMaxEnabled, type LocalImageModelRoute } from '../local-images/LocalImageCapabilities';
import type { CompletionNotificationReadiness } from '../app/CompletionNotificationPort';
import { getImageModelLabel, isLocalImageModelSlug, MINIMAX_H3_IMAGE_MODEL, type LocalImageModelSlug } from '../utils/openaiModels';

interface SettingsViewProps {
    onOpenGenerate: () => void;
    apiKey: string | null;
    googleApiKey: string | null;
    localServerUrl: string | null;
    testLocalImageConnection?: (url: string) => ReturnType<typeof discoverLocalImageModels>;
    localReasoning: LocalReasoningConfig | null;
    completionNotificationsEnabled: boolean;
    completionNotificationReadiness: CompletionNotificationReadiness;
    onApiKeyChange: (key: string) => boolean;
    onGoogleApiKeyChange: (key: string) => boolean;
    onLocalServerUrlChange: (url: string) => void;
    onLocalReasoningChange: (config: LocalReasoningConfig | null) => void;
    onCompletionNotificationsChange: (enabled: boolean) => void;
}

const SettingsView: React.FC<SettingsViewProps> = ({
    onOpenGenerate,
    apiKey,
    googleApiKey,
    localServerUrl,
    testLocalImageConnection,
    localReasoning,
    completionNotificationsEnabled,
    completionNotificationReadiness,
    onApiKeyChange,
    onGoogleApiKeyChange,
    onLocalServerUrlChange,
    onLocalReasoningChange,
    onCompletionNotificationsChange,
}) => {
    return (
        <div className="settings-container">
            <header className="view-header">
                <h1>Settings</h1>
                <p>Connect the providers you use. Your archive and settings are stored in this browser.</p>
                <button className="btn-text-link" onClick={onOpenGenerate}>Back to Generate →</button>
            </header>

            <ProviderKeySection
                title="OpenAI API Key"
                description="Use OpenAI image and reasoning models."
                placeholder="sk-..."
                initialKey={apiKey ?? ''}
                onSaveKey={onApiKeyChange}
            />

            <ProviderKeySection
                title="Google (Gemini) API Key"
                description="Use Google image and reasoning models."
                placeholder="AIza..."
                initialKey={googleApiKey ?? ''}
                onSaveKey={onGoogleApiKeyChange}
            />

            <LocalServerSection
                localServerUrl={localServerUrl}
                onSave={onLocalServerUrlChange}
                testConnection={testLocalImageConnection}
            />

            <LocalReasoningSection config={localReasoning} onSave={onLocalReasoningChange} />

            <section className="settings-section glass-panel">
                <div className="section-title">
                    <Bell size={20} className={completionNotificationsEnabled ? 'icon-green' : 'icon-purple'} />
                    <h2>Completion notifications</h2>
                    <span className="status-badge">{getReadinessLabel(completionNotificationReadiness)}</span>
                </div>

                <label className="settings-toggle-row">
                    <input
                        type="checkbox"
                        checked={completionNotificationsEnabled}
                        onChange={(event) => onCompletionNotificationsChange(event.target.checked)}
                        disabled={completionNotificationReadiness === 'unsupported' || completionNotificationReadiness === 'insecure-context'}
                    />
                    <span>Notify when runs finish in the background</span>
                </label>
            </section>

            <section className="settings-section glass-panel mobile-about">
                <div className="section-title">
                    <h2>About</h2>
                </div>
                <ProjectLinks className="project-links" />
            </section>
        </div>
    );
};

const settingsMessages = {
    ok: { label: 'OK', marker: <circle cx="7" cy="7" r="4" fill="currentColor" stroke="none" /> },
    warning: { label: 'WARNING', marker: <path d="M7 2 L12 7 L7 12 L2 7 Z" strokeLinejoin="round" /> },
    error: { label: 'ERROR', marker: <path d="M2.25 2.25h9.5v9.5h-9.5z M4.5 4.5l5 5 M9.5 4.5l-5 5" /> },
};

function SettingsMessage({ severity, id, children }: {
    severity: keyof typeof settingsMessages;
    id?: string;
    children: React.ReactNode;
}) {
    const { label, marker } = settingsMessages[severity];
    return (
        <div id={id} className="settings-message" data-severity={severity} role={severity === 'error' ? 'alert' : 'status'}>
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5">
                {marker}
            </svg>
            <div>
                <strong className="settings-message-label">{label}</strong>
                {children}
            </div>
        </div>
    );
}

type LocalReasoningConnection =
    | { status: 'testing' }
    | { status: 'connected'; catalog: LocalReasoningCatalog }
    | { status: 'failed'; message: string };

function LocalReasoningSection({ config, onSave }: {
    config: LocalReasoningConfig | null;
    onSave: (config: LocalReasoningConfig | null) => void;
}) {
    const [baseUrl, setBaseUrl] = useState(config?.baseUrl ?? '');
    const [model, setModel] = useState(config?.model ?? '');
    const [status, setStatus] = useState<'idle' | 'invalid' | 'saved'>('idle');
    const [connection, setConnection] = useState<LocalReasoningConnection | null>(null);
    const changed = baseUrl.trim() !== (config?.baseUrl ?? '') || model.trim() !== (config?.model ?? '');
    const hasInput = Boolean(baseUrl.trim() || model.trim());
    const invalid = status === 'invalid';
    const endpoint = normalizeLocalReasoningBaseUrl(baseUrl);
    const testing = connection?.status === 'testing';
    const catalog = connection?.status === 'connected' ? connection.catalog : null;
    const modelIds = catalog?.modelIds ?? [];
    const modelSelected = modelIds.includes(model);
    const modelField = {
        id: 'local-reasoning-model',
        className: 'aura-input',
        disabled: testing,
        'aria-invalid': invalid,
        'aria-describedby': invalid ? 'local-reasoning-error' : undefined,
        onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
            setModel(event.target.value);
            setStatus('idle');
        },
    };

    const handleTest = async () => {
        if (!endpoint || testing) return;
        setStatus('idle');
        setConnection({ status: 'testing' });
        try {
            const catalog = await testLocalReasoningConnection(endpoint);
            setConnection({ status: 'connected', catalog });
        } catch (error) {
            setConnection({ status: 'failed', message: error instanceof Error ? error.message : 'Local connection test failed.' });
        }
    };

    const handleSave = (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const nextConfig = parseLocalReasoningConfig({ baseUrl, model });
        if (hasInput && !nextConfig) {
            setStatus('invalid');
            return;
        }

        onSave(nextConfig);
        setBaseUrl(nextConfig?.baseUrl ?? '');
        setModel(nextConfig?.model ?? '');
        setStatus('saved');
    };

    return (
        <section className="settings-section glass-panel" aria-labelledby="local-reasoning-heading">
            <div className="section-title">
                <Server size={20} className={config ? 'icon-green' : 'icon-purple'} />
                <h2 id="local-reasoning-heading">Local reasoning (Ollama or LM Studio)</h2>
                <span className="status-badge">{config ? 'Configured' : 'Not configured'}</span>
            </div>
            <p className="section-desc">
                Use a downloaded vision model with cloud features disabled. Allow this app’s origin in Ollama with <code>OLLAMA_ORIGINS</code>, or enable CORS in LM Studio.
            </p>
            <form className="input-section" onSubmit={handleSave} noValidate>
                <label htmlFor="local-reasoning-url">Reasoning server URL</label>
                <div className="input-group">
                    <input
                        id="local-reasoning-url"
                        type="url"
                        placeholder="http://127.0.0.1:11434"
                        value={baseUrl}
                        disabled={testing}
                        onChange={(event) => {
                            setBaseUrl(event.target.value);
                            setStatus('idle');
                            setConnection(null);
                        }}
                        className="aura-input"
                        aria-invalid={invalid}
                        aria-describedby={invalid ? 'local-reasoning-error' : undefined}
                    />
                    <button type="button" className="btn-ghost" onClick={() => { void handleTest(); }} disabled={!endpoint || testing}>
                        {testing ? 'Testing…' : 'Test connection'}
                    </button>
                </div>
                <label htmlFor="local-reasoning-model">Local model ID</label>
                {modelIds.length > 0 ? (
                    <select {...modelField} value={modelSelected ? model : ''}>
                        <option value="" disabled>Select a model</option>
                        {modelIds.map((id) => <option key={id} value={id}>{id}</option>)}
                    </select>
                ) : <input {...modelField} type="text" value={model} />}
                <div className="input-group">
                    <button type="submit" className="btn-amber" disabled={!changed || testing || (modelIds.length > 0 && !modelSelected)}>
                        <Save size={18} />
                        {!hasInput && config ? 'Disconnect local reasoning' : 'Save local reasoning'}
                    </button>
                </div>
                {status === 'saved' && <SettingsMessage severity="ok">
                    {config ? 'Local reasoning settings saved.' : 'Local reasoning disconnected.'}
                </SettingsMessage>}
                {connection?.status === 'failed' && <SettingsMessage severity="error">
                    {connection.message}
                </SettingsMessage>}
                {catalog && <SettingsMessage severity={modelIds.length > 0 && catalog.visionVerified ? 'ok' : 'warning'}>
                    {modelIds.length > 0
                        ? (catalog.visionVerified ? 'Connected. Vision models loaded.' : 'Connected. Vision support could not be verified.')
                        : (catalog.visionVerified ? 'Connected. No vision-capable models found.' : 'Connected. No model IDs reported.')}
                </SettingsMessage>}
                {invalid && <SettingsMessage id="local-reasoning-error" severity="error">
                    Enter a loopback server URL and a vision model ID.
                </SettingsMessage>}
            </form>
        </section>
    );
}

interface LocalServerSectionProps {
    localServerUrl: string | null;
    onSave: (url: string) => void;
    testConnection?: SettingsViewProps['testLocalImageConnection'];
}

function MiniMaxTerms() {
    return (
        <p className="section-desc">
            MiniMax-H3-Image is off by default. Its{' '}
            <a className="inline-link" href="https://huggingface.co/MiniMaxAI/MiniMax-H3-Image/blob/main/LICENSE"
                target="_blank" rel="noopener noreferrer">Community License</a>{' '}
            excludes the EU, UK, South Korea and US, including use of generated images.{' '}
            <a className="inline-link" href="https://platform.minimax.io/console/license"
                target="_blank" rel="noopener noreferrer">Request authorization</a>
        </p>
    );
}

const LocalServerSection: React.FC<LocalServerSectionProps> = ({ localServerUrl, onSave, testConnection = discoverLocalImageModels }) => {
    const [draftUrl, setDraftUrl] = useState(localServerUrl ?? '');
    const [error, setError] = useState<string | null>(null);
    const [saved, setSaved] = useState(false);
    const [testing, setTesting] = useState(false);
    const [connection, setConnection] = useState<Awaited<ReturnType<typeof discoverLocalImageModels>> | null>(null);
    const configuredUrl = normalizeLocalServerUrl(localServerUrl);
    const authorized = !!configuredUrl && miniMaxEnabled(configuredUrl);
    const showMiniMax = authorized || (connection?.status === 'connected' && connection.modelIds.includes(MINIMAX_H3_IMAGE_MODEL));

    const handleSave = () => {
        const url = normalizeLocalServerUrl(draftUrl);
        if (draftUrl.trim() && !url) {
            setError('Enter a valid server URL starting with http:// or https://.');
            return;
        }
        onSave(url ?? '');
        setDraftUrl(url ?? '');
        setError(null);
        setConnection(null);
        setSaved(true);
    };

    const handleTest = async () => {
        if (!configuredUrl) return;
        setTesting(true);
        setConnection(null);
        try {
            setConnection(await testConnection(configuredUrl));
        } finally {
            setTesting(false);
        }
    };

    return (
        <section className="settings-section glass-panel">
            <div className="section-title">
                <Server size={20} className={configuredUrl ? 'icon-green' : 'icon-purple'} />
                <h2>Local server (stable-diffusion.cpp)</h2>
                <span className="status-badge">{configuredUrl ? 'Configured' : 'Not configured'}</span>
            </div>
            <p className="section-desc">Connect to an sd-server on your machine or behind llama-swap. The URL is stored in this browser.</p>
            <label htmlFor="local-server-url">Server URL</label>
            <div className="input-group">
                <input
                    id="local-server-url"
                    type="url"
                    placeholder="http://127.0.0.1:1234"
                    value={draftUrl}
                    disabled={testing}
                    onChange={(event) => {
                        setDraftUrl(event.target.value);
                        setError(null);
                        setSaved(false);
                        setConnection(null);
                    }}
                    className="aura-input"
                    aria-invalid={!!error}
                    aria-describedby={error ? 'local-server-url-error' : undefined}
                />
                <button className="btn-amber" onClick={handleSave} disabled={draftUrl.trim() === (localServerUrl ?? '') || testing}>
                    {saved ? <CheckCircle2 size={18} /> : <Save size={18} />}
                    {saved ? 'Saved' : !draftUrl.trim() && configuredUrl ? 'Disconnect' : 'Save'}
                </button>
                <button className="btn-ghost" onClick={() => { void handleTest(); }} disabled={!configuredUrl || normalizeLocalServerUrl(draftUrl) !== configuredUrl || testing}>
                    {testing ? 'Testing…' : 'Test connection'}
                </button>
            </div>
            <Presence>
                {error && <SettingsMessage key="error" id="local-server-url-error" severity="error">{error}</SettingsMessage>}
                {connection && (
                    <SettingsMessage key="connection" severity={connection.status === 'connected'
                        ? (connection.modelIds.length ? 'ok' : 'warning')
                        : 'error'}>
                        {connection.status === 'connected'
                            ? `Connected. ${connection.modelIds.length ? `Model IDs: ${connection.modelIds.join(', ')}` : 'No model IDs reported.'}`
                            : connection.status === 'http-error'
                                ? (
                                    <p>
                                        Local server returned HTTP {connection.httpStatus}. Check that <strong>Server URL</strong> points to your local image server
                                        and that <code>/v1/models</code> returns its model list.
                                    </p>
                                ) : (
                                    <>
                                        <p>Could not reach the local server at <code>{connection.url}</code>.</p>
                                        <p>
                                            Run <code>scripts/local-image-server.sh serve</code> from the AURA checkout.
                                            Check the host and port in <strong>Server URL</strong>, save any changes, then select <strong>Test connection</strong> again.
                                        </p>
                                        <a
                                            className="inline-link"
                                            href="https://github.com/rupertgermann/ai-image-aura/blob/main/README.md#local-image-server-qwen-image-21--flux2-klein-4b"
                                            target="_blank"
                                            rel="noopener noreferrer"
                                        >
                                            First-time setup and port settings
                                        </a>
                                    </>
                                )}
                    </SettingsMessage>
                )}
            </Presence>
            {configuredUrl && showMiniMax && (
                <>
                    <MiniMaxTerms />
                    <label className="settings-toggle-row">
                        <input type="checkbox" checked={authorized} disabled={testing}
                            onChange={event => {
                                try {
                                    setMiniMaxEnabled(configuredUrl, event.target.checked);
                                    setError(null);
                                    void handleTest();
                                } catch {
                                    setError('Could not update MiniMax access. Check browser session storage.');
                                }
                            }} />
                        <span>I am authorized to use MiniMax-H3-Image. Enable it for this server in this tab.</span>
                    </label>
                </>
            )}
            {configuredUrl && connection?.status === 'connected' && connection.models.length > 0 && (
                <LocalImageModelCapabilities url={configuredUrl} models={connection.models} />
            )}
            <details className="section-desc local-model-download">
                <summary>Install or remove local image models</summary>
                <p>
                    Stop the server, then run this in a terminal from the AURA checkout.
                    Use the arrow keys and Space to select models. Press Enter to review installs and removals.
                </p>
                <code>scripts/local-image-server.sh manage</code>
                <p>
                    To install the eight standard models (about 90 GB of weights), follow the{' '}
                    <a className="inline-link" href="https://github.com/rupertgermann/ai-image-aura/blob/main/README.md#download-more-local-image-models"
                        target="_blank" rel="noopener noreferrer">Hugging Face setup guide</a>, then run
                </p>
                <code>scripts/local-image-server.sh download all</code>
                {!showMiniMax && <MiniMaxTerms />}
                <p>Bulk downloads and automatic startup skip MiniMax. Authorized users must select it explicitly in the terminal and confirm access after testing the connection.</p>
                <p>Restart the server with <code>scripts/local-image-server.sh serve</code>, then select <strong>Test connection</strong>.</p>
            </details>
        </section>
    );
};

function LocalImageModelCapabilities({ url, models }: { url: string; models: readonly LocalImageModelRoute[] }) {
    const [model, setModel] = useState<LocalImageModelSlug | null>(null);
    const state = useLocalImageModelRoute({ credential: url, model });
    const route = state.status === 'resolved' ? state.route : undefined;
    const operations = route && ([
        ['generation', 'Generation'],
        ['edits', 'Reference edits'],
        ['transformMask', 'Painted masks'],
        ['layerDecomposition', 'Layer decomposition'],
        ['magicPrompt', 'Magic Prompt'],
        ['snapback', 'Snapback'],
        ['imageLora', 'Image LoRA'],
        ['advancedSampling', 'Advanced sampling'],
        ['editExactSize', 'Exact-size edits'],
    ] as const).filter(([id]) => route.features[id]).map(([, label]) => label);

    return <div className="option-group">
        <label htmlFor="local-image-model-capabilities">Check model capabilities</label>
        <select id="local-image-model-capabilities" value={model ?? ''} onChange={(event) => {
            const id = event.target.value;
            setModel(isLocalImageModelSlug(id) ? id : null);
        }}>
            <option value="">Select a model</option>
            {models.map(({ id }) => <option key={id} value={id}>
                {getImageModelLabel(id)}{isPreferredLocalFlux(id, models, 'generation') ? ' (preferred)' : ''}
            </option>)}
        </select>
        {state.status === 'checking' && <p role="status">Checking model runtime…</p>}
        {route && <pre className="local-model-output">
            <code>{route.id} · {route.runtime}{route.runtimeRevision ? ` (${route.runtimeRevision})` : ''} · {route.routing}</code>
            <code>{route.ready === true ? 'Weights ready' : route.ready === false ? 'Runtime unavailable' : 'Weight readiness unverified'}
                {route.weightRevision && `\n${route.weightRevision.replaceAll(',', ',\n')}`}
            </code>
            {route.ready !== false && !!operations?.length && <code>{operations.join(' · ')}</code>}
        </pre>}
        {route?.ready === false && <p className="error-message mini" role="alert">
            {route.reason ?? 'Check the model weights and restart the local image server.'}
        </p>}
        {state.status === 'error' && <p className="error-message mini" role="alert">{state.message}</p>}
    </div>;
}

interface ProviderKeySectionProps {
    title: string;
    description: string;
    placeholder: string;
    initialKey: string;
    onSaveKey: (key: string) => boolean;
}

const ProviderKeySection: React.FC<ProviderKeySectionProps> = ({
    title,
    description,
    placeholder,
    initialKey,
    onSaveKey,
}) => {
    const configured = !!initialKey;
    const [tempKey, setTempKey] = useState(() => initialKey);
    const [status, setStatus] = useState<'idle' | 'saved' | 'failed'>('idle');
    const handleSave = () => {
        setStatus(onSaveKey(tempKey.trim()) ? 'saved' : 'failed');
    };

    return (
        <section className="settings-section glass-panel">
            <div className="section-title">
                <Key size={20} className={configured ? 'icon-green' : 'icon-purple'} />
                <h2>{title}</h2>
                {configured && (
                    <div className="badge-configured">
                        <ShieldCheck size={14} />
                        <span>Configured</span>
                    </div>
                )}
            </div>

            <p className="section-desc">
                {description} Your key is stored in this browser and sent only to the provider.
            </p>

            <div className="input-group">
                <input
                    type="password"
                    aria-label={title}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={placeholder}
                    value={tempKey}
                    onChange={(e) => { setTempKey(e.target.value); setStatus('idle'); }}
                    className="aura-input"
                />
                <button
                    className="btn-amber"
                    onClick={handleSave}
                    disabled={tempKey.trim() === initialKey}
                >
                    {status === 'saved' ? <CheckCircle2 size={18} /> : <Save size={18} />}
                    {status === 'saved' ? 'Saved' : !tempKey.trim() && configured ? 'Remove key' : 'Save key'}
                </button>
            </div>

            {status === 'failed' ? (
                <SettingsMessage severity="error">
                    Could not {tempKey.trim() ? 'save' : 'remove'} your key. {configured && 'The saved key is unchanged. '}
                    Check browser storage and try again.
                </SettingsMessage>
            ) : !configured ? (
                <SettingsMessage severity="warning">Add a key when you want to use this provider.</SettingsMessage>
            ) : (
                <SettingsMessage severity="ok">Key saved on this device.</SettingsMessage>
            )}
        </section>
    );
};

function getReadinessLabel(readiness: CompletionNotificationReadiness) {
    switch (readiness) {
        case 'unsupported':
            return 'Unsupported';
        case 'insecure-context':
            return 'Unavailable';
        case 'denied':
            return 'Denied';
        case 'granted':
            return 'Allowed';
        case 'default':
            return 'Off';
    }
}

export default SettingsView;
