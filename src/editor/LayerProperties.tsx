import { useId, useState } from 'react';
import { ARCHIVE_LAYER_FONTS, type ArchiveLayerFont, type ArchiveShapeLayer, type ArchiveTextLayer } from '../db/types';
import { DEFAULT_SHAPE_FILL, type ShapeLayerProperties, type TextLayerProperties } from './layers';

const FONT_LABELS: Record<ArchiveLayerFont, string> = {
    'sans-serif': 'Sans serif',
    serif: 'Serif',
    monospace: 'Monospace',
};

export function TextLayerControls({ layer, onEdit }: {
    layer: ArchiveTextLayer;
    onEdit: (patch: Partial<TextLayerProperties>) => void;
}) {
    const textId = useId();
    const fontId = useId();
    return (
        <fieldset className="layer-properties" disabled={layer.locked}>
            <div className="layer-property layer-property-wide">
                <label htmlFor={textId}>Text content</label>
                <textarea id={textId} rows={2} value={layer.text} onChange={(event) => onEdit({ text: event.currentTarget.value })} />
            </div>
            <div className="layer-property layer-property-wide">
                <label htmlFor={fontId}>Font</label>
                <select id={fontId} value={layer.font} onChange={(event) => {
                    const value = event.currentTarget.value;
                    const font = ARCHIVE_LAYER_FONTS.find((option) => option === value);
                    if (font) onEdit({ font });
                }}>
                    {ARCHIVE_LAYER_FONTS.map((font) => <option key={font} value={font}>{FONT_LABELS[font]}</option>)}
                </select>
            </div>
            <LayerNumberField label="Font size" value={layer.fontSize} onChange={(fontSize) => onEdit({ fontSize })} />
            <label className="layer-property">
                Text color
                <input type="color" value={layer.color} onChange={(event) => onEdit({ color: event.currentTarget.value })} />
            </label>
        </fieldset>
    );
}

export function ShapeLayerControls({ layer, onEdit }: {
    layer: ArchiveShapeLayer;
    onEdit: (patch: Partial<ShapeLayerProperties>) => void;
}) {
    const [lastFill, setLastFill] = useState(DEFAULT_SHAPE_FILL);
    return (
        <fieldset className="layer-properties" disabled={layer.locked}>
            <LayerNumberField label="Width" value={layer.width} onChange={(width) => onEdit({ width })} />
            <LayerNumberField label="Height" value={layer.height} onChange={(height) => onEdit({ height })} />
            <label className="layer-property">
                Fill color
                <input type="color" value={layer.fill ?? lastFill} disabled={layer.fill === null} onChange={(event) => onEdit({ fill: event.currentTarget.value })} />
            </label>
            <label className="layer-property">
                Stroke color
                <input type="color" value={layer.stroke} onChange={(event) => onEdit({ stroke: event.currentTarget.value })} />
            </label>
            <label className="layer-transparent-fill">
                <input type="checkbox" checked={layer.fill === null} onChange={(event) => {
                    if (event.currentTarget.checked) {
                        setLastFill(layer.fill ?? DEFAULT_SHAPE_FILL);
                        onEdit({ fill: null });
                    } else {
                        onEdit({ fill: lastFill });
                    }
                }} />
                Transparent fill
            </label>
            <LayerNumberField label="Stroke width" min={0} value={layer.strokeWidth} onChange={(strokeWidth) => onEdit({ strokeWidth })} />
        </fieldset>
    );
}

function LayerNumberField({ label, value, min = 1, onChange }: {
    label: string;
    value: number;
    min?: number;
    onChange: (value: number) => void;
}) {
    const [invalidInput, setInvalidInput] = useState<string | null>(null);
    return (
        <label className="layer-property">
            {label}
            <input
                type="number"
                min={min}
                step="any"
                value={invalidInput ?? value}
                onChange={(event) => {
                    const { value, valueAsNumber } = event.currentTarget;
                    if (Number.isFinite(valueAsNumber) && valueAsNumber >= min) {
                        setInvalidInput(null);
                        onChange(valueAsNumber);
                    } else {
                        setInvalidInput(value);
                    }
                }}
                onBlur={() => setInvalidInput(null)}
            />
        </label>
    );
}
