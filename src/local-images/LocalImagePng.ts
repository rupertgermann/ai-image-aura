import { isSeed, type LocalImageActualParameters } from './LocalImageRun';

const PNG_SIGNATURE = '\x89PNG\r\n\x1a\n';

export function readLocalPng(b64: string) {
    let binary: string;
    try {
        binary = atob(b64);
    } catch {
        return null;
    }
    if (!binary.startsWith(PNG_SIGNATURE) || binary.length < 33 || binary.slice(12, 16) !== 'IHDR') return null;

    const width = readUint32(binary, 16);
    const height = readUint32(binary, 20);
    const hasAlpha = binary.charCodeAt(25) === 6 || binary.charCodeAt(25) === 4;
    let parameters = '';
    let havePixels = false;
    let cursor = 8;
    while (cursor + 12 <= binary.length) {
        const length = readUint32(binary, cursor);
        const start = cursor + 8;
        const end = start + length;
        if (end + 4 > binary.length) return null;
        switch (binary.slice(cursor + 4, start)) {
            case 'IDAT':
                havePixels = true;
                break;
            case 'tEXt':
                if (binary.startsWith('parameters\0', start)) parameters = binary.slice(start + 11, end);
                break;
            case 'iTXt':
                if (binary.startsWith('parameters\0\0\0', start)) {
                    const languageEnd = binary.indexOf('\0', start + 13);
                    const keywordEnd = languageEnd < 0 ? -1 : binary.indexOf('\0', languageEnd + 1);
                    if (keywordEnd >= 0 && keywordEnd < end) parameters = binary.slice(keywordEnd + 1, end);
                }
                break;
            case 'IEND':
                return width && height && havePixels ? { width, height, hasAlpha, parameters } : null;
        }
        cursor = end + 4;
    }
    return null;
}

export function readNativeImageParameters(b64: string, generationInfo?: string) {
    const png = readLocalPng(b64);
    const infotext = png?.parameters || generationInfo || '';
    const line = infotext.trimEnd().split('\n').at(-1) ?? '';
    const fields = Object.fromEntries([...line.matchAll(/(?:^|, )([^:,]+): ([^,]+)/g)].map(([, key, value]) => [key, value.trim()]));
    const seed = Number(fields.Seed);
    const steps = Number(fields.Steps);
    const guidanceScale = Number(fields['CFG scale']);
    const actual: LocalImageActualParameters = {
        ...(png ? { width: png.width, height: png.height } : {}),
        ...(Number.isSafeInteger(steps) && steps > 0 ? { steps } : {}),
        ...(Number.isFinite(guidanceScale) ? { guidanceScale } : {}),
        ...(fields.Sampler ? { sampler: fields.Sampler } : {}),
        ...(fields.Schedule ? { scheduler: fields.Schedule } : {}),
    };
    return { actual, seed: isSeed(seed) ? seed : undefined };
}

function readUint32(binary: string, start: number): number {
    return binary.charCodeAt(start) * 0x1000000 + binary.charCodeAt(start + 1) * 0x10000
        + binary.charCodeAt(start + 2) * 0x100 + binary.charCodeAt(start + 3);
}
