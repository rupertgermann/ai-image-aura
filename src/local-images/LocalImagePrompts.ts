import { parseLocalReasoningConfig, type LocalReasoningConfig } from '../autopilot/localReasoningConfig';
import { fileToDataURL } from '../utils/file';
import { IDEOGRAM_4_6_DEV_IMAGE_MODEL, MOSS_IMAGE_SFT_IMAGE_MODEL, type NewLocalImageModelSlug } from '../utils/openaiModels';
import { planFluxCaption, reconcileFluxCaption, type FluxImageBox } from './FluxImageBoxes';
import { readLocalImageError } from './LocalNativeJobs';

export interface LocalImageDimensions { width: number; height: number }

export function validateStructuredImagePrompt(model: NewLocalImageModelSlug, caption: string, dimensions?: LocalImageDimensions) {
    if (model === IDEOGRAM_4_6_DEV_IMAGE_MODEL) {
        if (!isRecord(parseJson(caption))) throw new Error('Ideogram JSON captions must be a valid JSON object.');
        // The adapter uses the publisher's validators for the generation and edit schemas.
        return;
    }
    if (model !== MOSS_IMAGE_SFT_IMAGE_MODEL) throw new Error('This model does not accept a JSON layout prompt.');

    const layout = parseJson(caption);
    if (!isRecord(layout)) throw new Error('Paste a valid JSON object for the MOSS layout.');
    if (layout.bbox_format !== 'yxyx' || layout.bbox_coord_space !== 'abs_centralized'
        || !isRecord(layout.summary) || !isText(layout.summary.caption) || !Array.isArray(layout.items) || !layout.items.length) {
        throw new Error('MOSS layout JSON needs summary.caption, a nonempty items array, bbox_format "yxyx" and bbox_coord_space "abs_centralized".');
    }

    for (const [index, item] of layout.items.entries()) {
        if (!isRecord(item) || !isText(item.label) || !isText(item.caption)
            || (item.label === 'text' && !isText(item.text)) || !isCenteredBox(item.bbox, dimensions)) {
            throw new Error(`MOSS layout item ${index + 1} needs a label, caption and ordered integer [y_min, x_min, y_max, x_max] coordinates within the selected dimensions. Text items also need literal text.`);
        }
    }
}

export async function expandFluxImageCaption({ prompt, boxes, images, dimensions, reasoning, fetchImpl }: {
    prompt: string;
    boxes?: FluxImageBox[];
    images: File[];
    dimensions?: LocalImageDimensions;
    reasoning?: LocalReasoningConfig;
    fetchImpl: typeof fetch;
}): Promise<{ caption: string; structured: boolean }> {
    const plan = planFluxCaption(prompt, boxes, images.length);
    if (plan.finished) return { caption: plan.prompt, structured: true };

    const local = parseLocalReasoningConfig(reasoning);
    if (!local) throw new Error('Configure a local vision model in Settings for FLUX 3 prompt expansion.');

    const target = dimensions ? `TARGET CANVAS: ${dimensions.width}:${dimensions.height}\n\n` : '';
    const captionInput = `${target}${plan.prompt}`;
    const content = images.length ? [
        { type: 'text', text: captionInput },
        ...await Promise.all(images.map(async (image) => ({
            type: 'image_url',
            image_url: { url: await fileToDataURL(image) },
        }))),
    ] : captionInput;
    const response = await fetchImpl(`${local.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        redirect: 'error',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model: local.model,
            stream: false,
            max_tokens: 2048,
            // Qwen4 can spend the entire caption budget on thinking before emitting any text.
            ...(/^qwen4(?::|$)/i.test(local.model) ? { reasoning_effort: 'none' } : {}),
            messages: [
                { role: 'system', content: buildFluxSystemPrompt(plan.task, plan.locked.length > 0) },
                { role: 'user', content },
            ],
        }),
    }).catch(() => {
        throw new Error(`Could not reach the local vision server at ${local.baseUrl} for FLUX 3 prompt expansion. Check the URL, model and browser origin in Settings.`);
    });
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok) throw new Error(readLocalImageError(data) ?? `FLUX 3 prompt expansion returned HTTP ${response.status}.`);
    const choice: unknown = isRecord(data) && Array.isArray(data.choices) ? data.choices[0] : null;
    const message = isRecord(choice) ? choice.message : null;
    if (isRecord(choice) && (choice.finish_reason === 'length' || choice.finish_reason === 'content_filter')) {
        throw new Error('The local vision model did not finish its FLUX 3 caption. Check the model and context size in Settings.');
    }
    if (!isRecord(message) || !isText(message.content)) throw new Error('The local vision model did not return a FLUX 3 caption.');
    const text = message.content.trim();
    return { caption: reconcileFluxCaption(text, plan.locked, images.length), structured: plan.locked.length > 0 };
}

// Adapted from the publisher's t2i, i2i and bbox guidance for external VLMs.
// https://github.com/black-forest-labs/flux-3-image-klein/blob/bfc8889a4497f846416f253a3972a1941ac698b9/src/flux3/pup_prompts_external_vlm.json
function buildFluxSystemPrompt(task: 'generate' | 'edit', layout: boolean): string {
    const guidance = [
        'Write the detailed caption that the FLUX 3 Image Klein image model will receive. Preserve every specified subject, count, position, style, text and constraint. Make one coherent plan for the target aspect ratio, with precise visual facts and no mention of the aspect ratio in the caption. Quote requested lettering verbatim in its original language.',
        task === 'edit'
            ? 'The attached references are in order. The first is ref_image_0. For a bounded edit, name what changes in the base image and what remains untouched. For a new composition, name what to take from each ordered reference and what is newly generated. Ground every referent in the visible images. Preserve untargeted appearance and placement, and account for scale, perspective, light, shadow and occlusion where relevant.'
            : 'Start with the image medium, then describe one concrete subject and composition, with positions relative to the frame. Use a photographic medium by default and honor any specified style. Fill unspecified details with plausible visual choices.',
        layout
            ? `Output one caption paragraph, one space and one JSON array. Each row has a unique ID, an English description and [y_min,x_min,y_max,x_max] bounding boxes on a top-left 0–1000 grid. Cite each row in the caption as <id>. Retain the supplied box geometry and provenance exactly. ${task === 'edit' ? 'An edit row has id, from (target or ref_image_INDEX), src_bbox, tgt_bbox and desc; absent boxes are null.' : 'Each row has id, bbox and desc. Give each distinct object or text block a row.'}`
            : 'Return only the caption as prose, with no headings, JSON, coordinates or annotations.',
        'Return the model input without commentary or Markdown.',
    ];
    return guidance.join('\n\n');
}

function isCenteredBox(value: unknown, dimensions?: LocalImageDimensions): boolean {
    if (!Array.isArray(value) || value.length !== 4) return false;
    const [top, left, bottom, right] = value;
    if (typeof top !== 'number' || typeof left !== 'number' || typeof bottom !== 'number' || typeof right !== 'number'
        || !value.every(Number.isSafeInteger) || top >= bottom || left >= right) return false;
    if (!dimensions) return true;
    return top >= -dimensions.height / 2 && bottom <= dimensions.height / 2
        && left >= -dimensions.width / 2 && right <= dimensions.width / 2;
}

function isText(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

function parseJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
