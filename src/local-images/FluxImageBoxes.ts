export type FluxBoxCoordinates = [number, number, number, number];

export type FluxImageBox =
    | { id?: string; desc: string; bbox: FluxBoxCoordinates }
    | {
        id?: string;
        desc: string;
        from: 'target' | `ref_image_${number}`;
        src_bbox?: FluxBoxCoordinates | null;
        tgt_bbox?: FluxBoxCoordinates | null;
    };

type CaptionBox = FluxImageBox & { id: string };

const VALID_BOX_ID = /^[a-z][a-z0-9_]*$/i;

export function parseFluxImageBoxes(value: unknown): FluxImageBox[] {
    if (!Array.isArray(value)) throw new Error('FLUX bounding boxes must be a JSON array.');
    const ids = new Set<string>();
    return value.map((row: unknown, index) => {
        const box = parseBox(row, 1, `obj_${index + 1}`);
        if (!box || ids.has(box.id)) {
            throw new Error(`Invalid or duplicate FLUX bounding box ${index + 1}. Use a unique ID, a description and ordered [y_min, x_min, y_max, x_max] coordinates from 0 to 1.`);
        }
        ids.add(box.id);
        return box;
    });
}

export function planFluxCaption(prompt: string, boxes: FluxImageBox[] | undefined, imageCount: number): {
    task: 'generate' | 'edit';
    prompt: string;
    locked: CaptionBox[];
    finished?: boolean;
} {
    const task = imageCount > 0 ? 'edit' : 'generate';
    const explicit = boxes?.length ? parseFluxImageBoxes(boxes).map(toCanvasBox) : [];
    const { caption, rows } = splitCaption(prompt);
    const detected = rows.map((row) => parseBox(row, 1000));
    const locked = explicit.length ? explicit : detected.filter((row) => row !== null);
    if (!locked.length || (!explicit.length && locked.length !== rows.length)) return { task, prompt, locked: [] };

    const ids = new Set(locked.map(({ id }) => id));
    if (ids.size !== locked.length) throw new Error('FLUX bounding box IDs must be unique.');
    if (locked.some((row) => !hasReference(row, imageCount))) {
        throw new Error('A FLUX bounding box refers to an image outside the ordered reference list.');
    }
    const original = explicit.length ? prompt : caption.replace(/^ORIGINAL PROMPT:\s*([\s\S]*?)\n\nLOCKED BOUNDING-BOX ANNOTATIONS[\s\S]*$/, '$1');
    const finished = !explicit.length && locked.every((row) => caption.includes(`<${row.id}>`));
    return {
        task,
        prompt: finished ? prompt : `ORIGINAL PROMPT:\n${original.trim()}\n\nLOCKED BOUNDING-BOX ANNOTATIONS ([y_min, x_min, y_max, x_max] on a top-left 0–1000 canvas). Retain every supplied identity, provenance, null and coordinate:\n${JSON.stringify(locked)}`,
        finished,
        locked,
    };
}

// Follow the publisher's box reconciliation: supplied geometry wins, even when the captioner renamed a region.
export function reconcileFluxCaption(text: string, locked: CaptionBox[], imageCount: number): string {
    if (!locked.length) return text;

    const result = splitCaption(text);
    let caption = result.caption;
    const rows = result.rows.flatMap((row) => {
        const box = parseBox(row, 1000);
        return box && hasReference(box, imageCount) ? [box] : [];
    });
    const lockedIds = new Set(locked.map(({ id }) => id));
    for (const lock of locked) {
        if (rows.some(({ id }) => id === lock.id)) continue;
        const matching = rows.find((row) => !lockedIds.has(row.id) && intersectionOverUnion(primaryBox(row), primaryBox(lock)) >= 0.9);
        if (!matching) continue;
        caption = caption.replaceAll(`<${matching.id}>`, `<${lock.id}>`);
        matching.id = lock.id;
    }

    const merged = locked.map((lock) => ({
        ...lock,
        desc: rows.find(({ id }) => id === lock.id)?.desc ?? lock.desc,
    }));
    for (const row of rows) {
        if (!caption.includes(`<${row.id}>`) || lockedIds.has(row.id)) continue;
        lockedIds.add(row.id);
        merged.push(row);
    }
    return `${caption} ${JSON.stringify(merged)}`;
}

function parseBox(value: unknown, scale: number, fallbackId?: string): CaptionBox | null {
    if (!isRecord(value) || typeof value.desc !== 'string' || !value.desc.trim()) return null;

    const id = value.id ?? fallbackId;
    if (typeof id !== 'string' || !VALID_BOX_ID.test(id)) return null;
    const desc = value.desc.trim();
    if ('bbox' in value) {
        const bbox = readCoordinates(value.bbox, scale);
        return bbox ? { id, desc, bbox } : null;
    }

    const { from, src_bbox, tgt_bbox } = value;
    if (!isBoxSource(from)) return null;
    const src = src_bbox == null ? null : readCoordinates(src_bbox, scale);
    const tgt = tgt_bbox == null ? null : readCoordinates(tgt_bbox, scale);
    if ((src_bbox != null && !src) || (tgt_bbox != null && !tgt)) return null;
    if (from === 'target' ? !tgt || src : !src) return null;
    return { id, desc, from, src_bbox: src, tgt_bbox: tgt };
}

function isBoxSource(value: unknown): value is 'target' | `ref_image_${number}` {
    return typeof value === 'string' && (value === 'target' || /^ref_image_\d+$/.test(value));
}

function readCoordinates(value: unknown, scale: number): FluxBoxCoordinates | null {
    if (!Array.isArray(value) || value.length !== 4) return null;
    const [top, left, bottom, right] = value;
    if (typeof top !== 'number' || typeof left !== 'number' || typeof bottom !== 'number' || typeof right !== 'number'
        || !(0 <= top && top < bottom && bottom <= scale && 0 <= left && left < right && right <= scale)
        || (scale === 1000 && Math.max(bottom, right) <= 1)) return null;
    return [top, left, bottom, right];
}

function toCanvasBox(box: FluxImageBox, index: number): CaptionBox {
    const id = box.id ?? `obj_${index + 1}`;
    const convert = ([y1, x1, y2, x2]: FluxBoxCoordinates): FluxBoxCoordinates => [
        Math.round(y1 * 1000), Math.round(x1 * 1000), Math.round(y2 * 1000), Math.round(x2 * 1000),
    ];
    const canvas = parseBox('bbox' in box
        ? { ...box, id, bbox: convert(box.bbox) }
        : { ...box, id, src_bbox: box.src_bbox ? convert(box.src_bbox) : null, tgt_bbox: box.tgt_bbox ? convert(box.tgt_bbox) : null }, 1000);
    if (!canvas) throw new Error(`FLUX bounding box ${index + 1} is too small for the 1000-cell model grid.`);
    return canvas;
}

function hasReference(box: CaptionBox, imageCount: number) {
    return !('from' in box) || box.from === 'target' || Number(box.from.slice('ref_image_'.length)) < imageCount;
}

function primaryBox(box: CaptionBox) {
    return 'bbox' in box ? box.bbox : box.tgt_bbox ?? box.src_bbox;
}

function intersectionOverUnion(a: FluxBoxCoordinates | null | undefined, b: FluxBoxCoordinates | null | undefined) {
    if (!a || !b) return 0;
    const intersection = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]))
        * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
    return intersection / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - intersection);
}

function splitCaption(text: string): { caption: string; rows: unknown[] } {
    if (!text.trimEnd().endsWith(']')) return { caption: text.trim(), rows: [] };

    for (let start = text.lastIndexOf('['); start >= 0; start = text.lastIndexOf('[', start - 1)) {
        const candidate: unknown = parseJson(text.slice(start));
        if (Array.isArray(candidate)) return { caption: text.slice(0, start).trim(), rows: candidate };
        if (start === 0) break;
    }
    return { caption: text.trim(), rows: [] };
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
