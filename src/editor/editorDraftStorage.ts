import { del, get, set } from 'idb-keyval';
import { isRecord, parseAdjustments, parseStoredLayerStack, requireString } from '../archive/ArchiveLayerMetadata';
import { DEFAULT_ADJUSTMENTS, type EditorDraft } from './layers';
import { validateSvgLayerSource } from './svgLayerSource';

const draftKey = (imageId: string) => `editor_${imageId}_draft`;

/** Keep image data out of localStorage's small, synchronous quota. */
export async function loadEditorDraft(imageId: string): Promise<EditorDraft | null> {
    const key = draftKey(imageId);
    const stored = await get<unknown>(key);
    if (stored != null) return restoreDraft(stored);
    const legacy = localStorage.getItem(key);
    if (!legacy) return null;
    const raw: unknown = JSON.parse(legacy);
    const draft = raw === null ? null : restoreDraft(raw);
    await set(key, draft);
    localStorage.removeItem(key);
    return draft;
}

function restoreDraft(value: unknown): EditorDraft {
    if (!isRecord(value)) throw new Error('Invalid editor draft');

    const layerStack = parseStoredLayerStack(value.layerStack);
    for (const layer of layerStack.layers) {
        if (layer.kind === 'svg') validateSvgLayerSource(layer.svgSource);
    }
    const adjustments = parseAdjustments(value.adjustments, 'composition') ?? layerStack.adjustments ?? DEFAULT_ADJUSTMENTS;
    const references = readDraftStringList(value.references, 'draft references');
    const selectedLayerIds = readDraftStringList(value.selectedLayerIds, 'draft selection');
    const primarySelectedLayerId = value.primarySelectedLayerId === null
        ? null : requireString(value.primarySelectedLayerId, 'draft primary selection');
    // Keep earlier drafts' AI save provenance while normalizing the editable state.
    return { ...value, layerStack, adjustments, references, selectedLayerIds, primarySelectedLayerId };
}

function readDraftStringList(value: unknown, label: string) {
    if (!Array.isArray(value)) throw new Error('Invalid ' + label);
    return Array.from(value, (entry) => requireString(entry, label));
}

export const saveEditorDraft = (imageId: string, draft: EditorDraft) => set(draftKey(imageId), draft);

export async function clearEditorDraft(imageId: string) {
    await del(draftKey(imageId));
    localStorage.removeItem(draftKey(imageId));
}
