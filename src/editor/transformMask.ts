export type TransformMaskCoverage = 'empty' | 'painted';

export function classifyTransformMaskCoverage(
    mask: Pick<ImageData, 'data' | 'width' | 'height'>,
): TransformMaskCoverage {
    const expectedLength = mask.width * mask.height * 4;
    const length = Math.min(mask.data.length, expectedLength);

    for (let alphaIndex = 3; alphaIndex < length; alphaIndex += 4) {
        if (mask.data[alphaIndex] > 0) {
            return 'painted';
        }
    }

    return 'empty';
}

export async function encodeProviderTransformMask({ mask, source, format }: {
    mask: Blob;
    source: Blob;
    format: 'openai-alpha' | 'local-grayscale';
}): Promise<Blob> {
    const { canvas, context } = await createTransformMaskCanvas({ mask, source });
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    for (let index = 0; index < pixels.data.length; index += 4) {
        const coverage = pixels.data[index + 3];
        if (format === 'local-grayscale') {
            pixels.data[index] = coverage;
            pixels.data[index + 1] = coverage;
            pixels.data[index + 2] = coverage;
            pixels.data[index + 3] = 255;
        } else {
            pixels.data[index + 3] = 255 - coverage;
        }
    }
    context.putImageData(pixels, 0, 0);
    return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Could not prepare transform mask.'));
    }, 'image/png'));
}

export async function maskTransformResult({ mask, source, resultUrl }: {
    mask: Blob;
    source: Blob;
    resultUrl: string;
}): Promise<string> {
    const { canvas, context } = await createTransformMaskCanvas({ mask, source });
    const result = await createImageBitmap(await (await fetch(resultUrl)).blob());
    try {
        // Keep the existing layers visible through the brush's unpainted pixels.
        context.globalCompositeOperation = 'source-in';
        context.drawImage(result, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/png');
    } finally {
        result.close();
    }
}

async function createTransformMaskCanvas({ mask, source }: { mask: Blob; source: Blob }) {
    const sourceBitmap = await createImageBitmap(source);
    try {
        const maskBitmap = await createImageBitmap(mask);
        try {
            if (maskBitmap.width !== sourceBitmap.width || maskBitmap.height !== sourceBitmap.height) {
                throw new Error('Transform mask dimensions must match the source image. Repaint the mask for this target.');
            }
            const canvas = document.createElement('canvas');
            canvas.width = maskBitmap.width;
            canvas.height = maskBitmap.height;
            const context = canvas.getContext('2d');
            if (!context) throw new Error('Could not prepare transform mask.');
            context.drawImage(maskBitmap, 0, 0);
            return { canvas, context };
        } finally {
            maskBitmap.close();
        }
    } finally {
        sourceBitmap.close();
    }
}
