import { useId } from 'react';
import type { LocalImageModelRoute } from '../local-images/LocalImageCapabilities';
import { validSamplingSteps, type LocalImageOptions, type LocalImageRun } from '../local-images/LocalImageRun';
import {
    FLUX_3_IMAGE_KLEIN_IMAGE_MODEL, IDEOGRAM_4_6_DEV_IMAGE_MODEL, MINIMAX_H3_IMAGE_MODEL,
    MOSS_IMAGE_SFT_IMAGE_MODEL, QWEN_IMAGE_2_1_IMAGE_MODEL, isLocalImageModelSlug,
    type ImageModelSlug, type LocalImageModelSlug,
} from '../utils/openaiModels';
import { getLocalPromptMode } from './localImageOptions';

interface LocalImageRunControlsProps {
    model: ImageModelSlug;
    route?: LocalImageModelRoute;
    operation: 'generation' | 'edit';
    options?: LocalImageOptions;
    onChange: (options: LocalImageOptions) => void;
    disabled?: boolean;
    hasReferences?: boolean;
    sourceDimensions?: { width: number; height: number };
    fluxBoxesText?: string;
    onFluxBoxesChange?: (text: string) => void;
}

const EXAMPLE_FLUX_BOXES = '[{"id":"bicycle","desc":"red bicycle","bbox":[0.2,0.5,0.9,0.95]}]';

// Match the checkpoint presets in scripts/local-image-server.sh, independently of STEPS overrides.
const recommendedSteps = {
    'flux-2-klein-4b': 4,
    'z-image-turbo': 8,
    'krea-2-turbo': 8,
    'moss-image-sft': 20,
    'flux-3-image-klein': 16,
    'minimax-h3-image': 6,
    'ideogram-4.6-dev': 12,
    'qwen-image-layered': 6,
} satisfies Record<Exclude<LocalImageModelSlug, typeof QWEN_IMAGE_2_1_IMAGE_MODEL>, number>;

function getRecommendedSteps(model: LocalImageModelSlug, route?: LocalImageModelRoute) {
    if (model !== QWEN_IMAGE_2_1_IMAGE_MODEL) return recommendedSteps[model];
    const checkpoint = route?.weightRevision?.split('@')[0];
    if (checkpoint && /turbo/i.test(checkpoint)) return 4;
    if (checkpoint && /qwen[_-]?image[_-]?2\.?1/i.test(checkpoint)) return 20;
}

export function LocalStepsField({ model, route, value, disabled, onChange }: {
    model: LocalImageModelSlug;
    route?: LocalImageModelRoute;
    value?: number;
    disabled?: boolean;
    onChange: (steps?: number) => void;
}) {
    const id = useId();
    const recommended = getRecommendedSteps(model, route);
    const fixed = model === MINIMAX_H3_IMAGE_MODEL || route?.features.samplingSteps === false;
    if (fixed) return <div className="prompt-header">
        <span className="section-label">Steps fixed at {recommended}</span>
        {value !== undefined && <button type="button" className="inline-link section-label" disabled={disabled}
            onClick={() => onChange(undefined)}>Clear saved override ({value})</button>}
    </div>;

    return <div className="option-group">
        <div className="prompt-header">
            <label htmlFor={id}>Steps</label>
            {recommended ? <button type="button" className="inline-link section-label" disabled={disabled}
                onClick={() => onChange(recommended)}>
                Recommended: {recommended}
            </button> : <span className="section-label">Recommended: 4 Turbo · 20 Base</span>}
        </div>
        <input id={id} type="number" min={1} max={100} step={1} disabled={disabled}
            value={value ?? ''} placeholder="Server default" aria-invalid={!validSamplingSteps(value)}
            onChange={(event) => onChange(event.target.value === '' ? undefined : event.target.valueAsNumber)} />
        {!validSamplingSteps(value) && <p className="error-message mini" role="alert">Choose a whole number of steps from 1 to 100.</p>}
    </div>;
}

export function LocalImageRunControls(props: LocalImageRunControlsProps) {
    const { model, route, disabled, options, onChange } = props;
    if (!isLocalImageModelSlug(model)) return null;
    return <>
        <LocalStepsField model={model} route={route} disabled={disabled} value={options?.steps}
            onChange={(steps) => onChange({ ...options, steps })} />
        <ModelSpecificControls {...props} />
    </>;
}

function ModelSpecificControls({
    model,
    route,
    operation,
    options = {},
    onChange,
    disabled,
    hasReferences = false,
    sourceDimensions,
    fluxBoxesText,
    onFluxBoxesChange,
}: LocalImageRunControlsProps) {
    if (model === FLUX_3_IMAGE_KLEIN_IMAGE_MODEL && onFluxBoxesChange) {
        return <details className="style-options">
            <summary>FLUX bounding boxes</summary>
            <label className="option-group">
                Bounding boxes JSON
                <textarea
                    className="prompt-input"
                    rows={4}
                    disabled={disabled}
                    placeholder={EXAMPLE_FLUX_BOXES}
                    value={fluxBoxesText ?? (options.fluxBoxes?.length ? JSON.stringify(options.fluxBoxes, null, 2) : '')}
                    onChange={(event) => onFluxBoxesChange(event.target.value)}
                />
            </label>
            <p className="field-relationship-note">Use [top, left, bottom, right] from 0 to 1. Reference boxes can identify inputs by their order.</p>
        </details>;
    }

    const moss = model === MOSS_IMAGE_SFT_IMAGE_MODEL;
    const ideogram = model === IDEOGRAM_4_6_DEV_IMAGE_MODEL;
    if (!moss && !ideogram) return null;

    const promptMode = getLocalPromptMode(model, route, options);
    const features = route?.features;
    const set = (patch: Partial<LocalImageOptions>) => onChange({ ...options, ...patch });
    const hasSource = hasReferences || operation === 'edit';
    const customSize = options.width !== undefined || options.height !== undefined;
    const exactReferenceSize = !customSize || (options.width === sourceDimensions?.width && options.height === sourceDimensions?.height);
    const snapbackEligible = hasSource && exactReferenceSize;
    const selectedAdapter = route?.adapters.find((adapter) => adapter.id === options.adapter?.id);
    const updateAdapter = (id: string) => {
        const adapter = route?.adapters.find((candidate) => candidate.id === id);
        set({
            adapter: adapter ? { id, revision: adapter.revision, strength: 1 } : undefined,
            guidanceScale: undefined,
            negativePrompt: undefined,
        });
    };

    return <div className="option-group">
        <label>
            Prompt mode
            <select value={promptMode} disabled={disabled} onChange={(event) => {
                const mode = event.target.value;
                if (mode === 'plain' || mode === 'magic' || mode === 'json') set({ promptMode: mode });
            }}>
                <option value="plain">Plain text</option>
                {ideogram && (features?.magicPrompt || promptMode === 'magic') && <option value="magic">Magic Prompt</option>}
                <option value="json">{moss ? 'Layout JSON' : 'Verbatim JSON'}</option>
            </select>
        </label>
        {moss && promptMode === 'json' && <p className="field-relationship-note">Match the canvas to the layout in pixels. Use multiples of 16. Text and coordinates are sent as written.</p>}
        {ideogram && promptMode === 'json' && <label>
            JSON validation
            <select value={options.captionValidation ?? 'strict'} disabled={disabled} onChange={(event) => {
                set({ captionValidation: event.target.value === 'warn' ? 'warn' : 'strict' });
            }}>
                <option value="strict">Strict</option>
                <option value="warn">Warnings</option>
            </select>
        </label>}
        {(ideogram || promptMode === 'json') &&
            <div className="image-model-options-grid">
                <NumberField label="Width (px)" value={options.width} placeholder={moss ? undefined : sourceDimensions?.width.toString() ?? (hasSource ? 'Reference 1' : '1024')}
                    min={moss ? 64 : 256} max={moss ? 4096 : 8192} step={16} disabled={disabled} onChange={(width) => set({ width })} />
                <NumberField label="Height (px)" value={options.height} placeholder={moss ? undefined : sourceDimensions?.height.toString() ?? (hasSource ? 'Reference 1' : '1024')}
                    min={moss ? 64 : 256} max={moss ? 4096 : 8192} step={16} disabled={disabled} onChange={(height) => set({ height })} />
                <NumberField label="Seed" value={options.seed} placeholder="Random" min={0} max={Number.MAX_SAFE_INTEGER} disabled={disabled} onChange={(seed) => set({ seed })} />
            </div>}
        {ideogram && <>
            {features?.snapback && <>
                <label>
                    <input type="checkbox" checked={snapbackEligible && (options.snapback ?? true)} disabled={disabled || !snapbackEligible}
                        onChange={(event) => set({ snapback: event.target.checked })} /> Snapback
                </label>
                {!snapbackEligible && <p className="field-relationship-note">Snapback applies when the output matches the size of image 1.</p>}
            </>}
            {features?.advancedSampling && <details className="style-options">
                <summary>Advanced sampling</summary>
                <div className="image-model-options-grid">
                    {selectedAdapter?.captionDropout && <NumberField label="Guidance scale" value={options.guidanceScale} placeholder="1" min={1} step="any" disabled={disabled} onChange={(guidanceScale) => set({ guidanceScale })} />}
                    <NumberField label="Mu" value={options.mu} placeholder="1.25" step="any" disabled={disabled} onChange={(mu) => set({ mu })} />
                    <NumberField label="Std" value={options.std} placeholder="2.25" min={0} step="any" disabled={disabled} onChange={(std) => set({ std })} />
                    <NumberField label="Alpha" value={options.alpha} placeholder="0.25" min={0} step="any" disabled={disabled} onChange={(alpha) => set({ alpha })} />
                </div>
            </details>}
            {features?.imageLora && <>
                <label>
                    Image LoRA
                    <select value={options.adapter?.id ?? ''} disabled={disabled} onChange={(event) => updateAdapter(event.target.value)}>
                        <option value="">None</option>
                        {route?.adapters.map((adapter) => <option key={adapter.id} value={adapter.id}>{adapter.label ?? adapter.id}</option>)}
                        {options.adapter && !selectedAdapter && <option value={options.adapter.id}>{options.adapter.id} (unavailable)</option>}
                    </select>
                </label>
                {options.adapter && <NumberField label="LoRA strength" value={options.adapter.strength} step="any" disabled={disabled} onChange={(strength) => {
                    if (options.adapter) set({ adapter: { ...options.adapter, strength: strength ?? 1 } });
                }} />}
                {selectedAdapter?.captionDropout &&
                    <label>Negative prompt<input type="text" value={options.negativePrompt ?? ''} disabled={disabled} onChange={(event) => set({ negativePrompt: event.target.value })} /></label>
                }
            </>}
        </>}
    </div>;
}

export function LocalImageRunCaption({ run, onReuse }: { run?: LocalImageRun; onReuse?: () => void }) {
    if (!run?.effectiveCaption) return null;
    return <div className="actual-parameter-prompt">
        <span>Effective caption</span>
        <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{run.effectiveCaption}</p>
        {run.warnings?.map((warning) => <p key={warning} className="field-relationship-note">{warning}</p>)}
        {onReuse && <button type="button" className="btn-text-link" onClick={onReuse}>Use effective caption</button>}
    </div>;
}

function NumberField({ label, value, placeholder, onChange, min, max, step = 1, disabled }: {
    label: string;
    value?: number;
    placeholder?: string;
    min?: number;
    max?: number;
    step?: number | 'any';
    disabled?: boolean;
    onChange: (value: number | undefined) => void;
}) {
    return <label className="option-group">
        {label}
        <input type="number" value={value ?? ''} placeholder={placeholder} min={min} max={max} step={step} disabled={disabled}
            onChange={(event) => {
                const number = event.target.valueAsNumber;
                onChange(Number.isNaN(number) ? undefined : number);
            }} />
    </label>;
}
