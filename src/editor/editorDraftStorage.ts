import { del, get, set } from 'idb-keyval';
import { parseStoredLayerStack } from '../archive/ArchiveLayerMetadata';
import type { EditorDraft } from './layers';
import { validateSvgLayerSource } from './svgLayerSource';

const draftKey = (imageId: string) => `editor_${imageId}_draft`;

/** Keep image data out of localStorage's small, synchronous quota. */
export async function loadEditorDraft(imageId: string): Promise<EditorDraft | null> {
    const key = draftKey(imageId);
    const stored = await get<EditorDraft>(key);
    if (stored) return restoreDraftLayers(stored);
    const legacy = localStorage.getItem(key);
    if (!legacy) return null;
    const raw = JSON.parse(legacy) as EditorDraft | null;
    const draft = raw ? restoreDraftLayers(raw) : null;
    await set(key, draft);
    localStorage.removeItem(key);
    return draft;
}

function restoreDraftLayers(draft: EditorDraft): EditorDraft {
    const layerStack = parseStoredLayerStack(draft.layerStack);
    for (const layer of layerStack.layers) {
        if (layer.kind === 'svg') validateSvgLayerSource(layer.svgSource);
    }
    return { ...draft, layerStack };
}

export const saveEditorDraft = (imageId: string, draft: EditorDraft) => set(draftKey(imageId), draft);

export async function clearEditorDraft(imageId: string) {
    await del(draftKey(imageId));
    localStorage.removeItem(draftKey(imageId));
}
