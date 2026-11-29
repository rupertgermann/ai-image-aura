import type { EditorAdjustments } from './layers';

export function applyPixelAdjustments(context: CanvasRenderingContext2D, adjustments: EditorAdjustments) {
    const { width, height } = context.canvas;
    const image = context.getImageData(0, 0, width, height);
    const { data } = image;
    const { brightness, contrast, saturation, filter } = adjustments;
    const blur = filter === 'blur(5px)';
    const brightnessScale = brightness / 100;
    const contrastScale = contrast / 100;
    const saturationScale = saturation / 100;
    const tone = Array.from({ length: 256 }, (_, value) => {
        const brightened = Math.min(255, value * brightnessScale);
        return clampChannel((brightened - 127.5) * contrastScale + 127.5);
    });

    // CSS filters clamp each stage before applying the next one.
    for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] === 0) continue;
        const r = tone[data[i]];
        const g = tone[data[i + 1]];
        const b = tone[data[i + 2]];
        const luma = r * 0.213 + g * 0.715 + b * 0.072;
        const red = clampChannel(luma + (r - luma) * saturationScale);
        const green = clampChannel(luma + (g - luma) * saturationScale);
        const blue = clampChannel(luma + (b - luma) * saturationScale);

        if (filter === 'grayscale(100%)') {
            data[i] = data[i + 1] = data[i + 2] = red * 0.2126 + green * 0.7152 + blue * 0.0722;
        } else if (filter === 'sepia(100%)') {
            data[i] = red * 0.393 + green * 0.769 + blue * 0.189;
            data[i + 1] = red * 0.349 + green * 0.686 + blue * 0.168;
            data[i + 2] = red * 0.272 + green * 0.534 + blue * 0.131;
        } else {
            const alpha = blur ? data[i + 3] / 255 : 1;
            data[i] = red * alpha;
            data[i + 1] = green * alpha;
            data[i + 2] = blue * alpha;
        }
    }

    if (blur) {
        blurScanlines(data, width, height, 4, width * 4);
        blurScanlines(data, height, width, width * 4, 4);
        for (let i = 0; i < data.length; i += 4) {
            const alpha = data[i + 3];
            if (alpha === 0) continue;
            data[i] = data[i] * 255 / alpha;
            data[i + 1] = data[i + 1] * 255 / alpha;
            data[i + 2] = data[i + 2] * 255 / alpha;
        }
    }
    context.putImageData(image, 0, 0);
}

function clampChannel(value: number) {
    return Math.max(0, Math.min(255, value));
}

// Filter Effects Level 1 approximates a 5px Gaussian with three 9-pixel box blurs.
const boxSize = 9;
const kernelRadius = 3 * (boxSize - 1) / 2;
const kernelWeight = boxSize ** 3;

function blurScanlines(data: Uint8ClampedArray, length: number, count: number, pixelStep: number, lineStep: number) {
    const inputHistory = new Int32Array(boxSize);
    const firstHistory = new Int32Array(boxSize);
    const secondHistory = new Int32Array(boxSize);
    for (let offset = 0; offset < count * lineStep; offset += lineStep) {
        for (let channel = 0; channel < 4; channel++) {
            inputHistory.fill(0);
            firstHistory.fill(0);
            secondHistory.fill(0);
            let first = 0;
            let second = 0;
            let third = 0;
            let slot = 0;
            // Each sum replaces the sample received one box width earlier.
            for (let i = 0; i < length + kernelRadius; i++) {
                const source = i < length ? data[offset + i * pixelStep + channel] : 0;
                first += source - inputHistory[slot];
                second += first - firstHistory[slot];
                third += second - secondHistory[slot];
                inputHistory[slot] = source;
                firstHistory[slot] = first;
                secondHistory[slot] = second;
                if (i >= kernelRadius) data[offset + (i - kernelRadius) * pixelStep + channel] = third / kernelWeight;
                slot = slot === boxSize - 1 ? 0 : slot + 1;
            }
        }
    }
}
