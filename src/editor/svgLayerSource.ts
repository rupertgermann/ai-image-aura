const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace';
const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/';
const XLINK_NAMESPACE = 'http://www.w3.org/1999/xlink';

const staticElements = new Set(
    'svg g defs symbol use path rect circle ellipse line polyline polygon text tspan textPath title desc clipPath mask pattern linearGradient radialGradient stop marker style'.split(' '),
);
const referencingElements = new Set(['use', 'textPath', 'linearGradient', 'radialGradient', 'pattern']);
const presentationAttributes = new Set((
    'fill fill-opacity fill-rule stroke stroke-opacity stroke-width stroke-linecap stroke-linejoin ' +
    'stroke-miterlimit stroke-dasharray stroke-dashoffset color opacity clip-path clip-rule mask ' +
    'marker-start marker-mid marker-end stop-color stop-opacity font-family font-size font-style font-weight ' +
    'font-variant text-anchor dominant-baseline alignment-baseline baseline-shift letter-spacing word-spacing ' +
    'direction unicode-bidi paint-order shape-rendering text-rendering vector-effect visibility display overflow'
).split(' '));
const geometryAttributes = new Set((
    'id class version viewBox preserveAspectRatio transform d points pathLength x y x1 y1 x2 y2 ' +
    'dx dy rotate width height rx ry cx cy r fx fy fr textLength lengthAdjust startOffset method spacing ' +
    'gradientUnits gradientTransform spreadMethod offset clipPathUnits maskUnits maskContentUnits ' +
    'patternUnits patternContentUnits patternTransform markerUnits markerWidth markerHeight refX refY orient'
).split(' '));

const svgNumber = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?';
const viewBoxSeparator = '(?:\\s*,\\s*|\\s+)';
const viewBoxPattern = new RegExp(
    '^' + Array.from({ length: 4 }, () => '(' + svgNumber + ')').join(viewBoxSeparator) + '$',
);
const absoluteUnits: Readonly<Record<string, number>> = {
    px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6, pt: 96 / 72, pc: 16,
};
const viewportLength = new RegExp('^(' + svgNumber + ')(px|in|cm|mm|q|pt|pc|%)?$', 'i');
const simpleStyleSelectors = /^[.#]?[a-z_][\w-]*(?:\s*,\s*[.#]?[a-z_][\w-]*)*$/i;

export function validateSvgLayerSource(source: string): { width: number; height: number } {
    return parseSvgLayerSource(source).size;
}

export function createSizedSvgLayerBlob(source: string, width: number, height: number): Blob {
    const { root, size } = parseSvgLayerSource(source);
    if (!root.hasAttribute('viewBox')) {
        root.setAttribute('viewBox', '0 0 ' + size.width + ' ' + size.height);
    }
    root.setAttribute('width', String(width));
    root.setAttribute('height', String(height));
    const xml = new XMLSerializer().serializeToString(root);
    return new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
}

function parseSvgLayerSource(source: string) {
    if (!source.trim()) throw new Error('SVG source is missing.');
    if (source.includes('<!DOCTYPE')) throw new Error('SVG document types are unsupported.');

    const xml = new DOMParser().parseFromString(source, 'image/svg+xml');
    if (xml.querySelector('parsererror')) throw new Error('Malformed SVG source.');
    const root = xml.documentElement;
    if (!root || root.namespaceURI !== SVG_NAMESPACE || root.localName !== 'svg') {
        throw new Error('SVG source must have an <svg> root in the SVG namespace.');
    }
    if (xml.createTreeWalker(xml, NodeFilter.SHOW_PROCESSING_INSTRUCTION).nextNode()) {
        throw new Error('SVG processing instructions are unsupported.');
    }

    const ids = new Set<string>();
    const references = new Set<string>();
    for (const element of [root, ...Array.from(root.querySelectorAll('*'))]) {
        if (element.namespaceURI !== SVG_NAMESPACE || !staticElements.has(element.localName)) {
            throw new Error('Unsupported SVG element <' + element.tagName + '>.');
        }

        const id = element.getAttribute('id');
        if (id) {
            if (ids.has(id)) throw new Error('SVG contains a duplicate ID "' + id + '".');
            ids.add(id);
        }

        for (const attribute of Array.from(element.attributes)) {
            validateSvgAttribute(element, attribute, references);
        }
        if (element.localName === 'style') {
            if (element.childElementCount > 0) throw new Error('Unsupported SVG stylesheet content.');
            validateSvgStylesheet(element.textContent, references);
        }
    }

    for (const reference of references) {
        if (!ids.has(reference)) throw new Error('SVG references a missing resource "#' + reference + '".');
    }

    return { root, size: readIntrinsicSize(root) };
}

function validateSvgAttribute(element: Element, attribute: Attr, references: Set<string>) {
    const { name, localName, namespaceURI, value } = attribute;
    if (namespaceURI === XMLNS_NAMESPACE
        || (namespaceURI === XML_NAMESPACE && (localName === 'space' || localName === 'lang'))) {
        return;
    }
    if (localName === 'href' && (namespaceURI === null || namespaceURI === XLINK_NAMESPACE)
        && referencingElements.has(element.localName)) {
        addLocalReference(value, references);
        return;
    }
    if (namespaceURI === null && name === 'style') {
        validateSvgDeclarations(value, references);
        return;
    }
    if (namespaceURI === null && name === 'type' && element.localName === 'style' && value === 'text/css') return;
    if (namespaceURI === null && presentationAttributes.has(name)) {
        validatePresentationValue(name, value, references);
        return;
    }
    if (namespaceURI !== null || !geometryAttributes.has(name)) {
        throw new Error('Unsupported SVG attribute "' + name + '".');
    }
}

function validateSvgStylesheet(stylesheet: string, references: Set<string>) {
    const rules = stylesheet.trim().split('}');
    if (rules.pop() !== '') throw new Error('Unsupported SVG stylesheet syntax.');
    for (const rule of rules) {
        const [selectors, declarations, extra] = rule.split('{');
        if (declarations === undefined || extra !== undefined || !simpleStyleSelectors.test(selectors.trim())) {
            throw new Error('Unsupported SVG style selector.');
        }
        validateSvgDeclarations(declarations, references);
    }
}

function validateSvgDeclarations(value: string, references: Set<string>) {
    for (const part of value.split(';')) {
        if (!part.trim()) continue;
        const colon = part.indexOf(':');
        const property = part.slice(0, colon).trim().toLowerCase();
        if (colon < 0 || !presentationAttributes.has(property)) {
            throw new Error('Unsupported SVG style property "' + property + '".');
        }
        validatePresentationValue(property, part.slice(colon + 1), references);
    }
}

function validatePresentationValue(property: string, value: string, references: Set<string>) {
    // Limit presentation syntax to literal values so CSS cannot hide or substitute a URL.
    if (/\\|\/\*|\b(?:var|env|attr)\s*\(/i.test(value)) {
        throw new Error('Unsupported SVG style value for "' + property + '".');
    }

    const remaining = value.replace(
        /\burl\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^'"()\s]+))\s*\)/gi,
        (_match, doubleQuoted: string | undefined, singleQuoted: string | undefined, bare: string | undefined) => {
            addLocalReference(doubleQuoted ?? singleQuoted ?? bare ?? '', references);
            return '';
        },
    );
    if (/\burl\s*\(/i.test(remaining) || (property === 'mask' && /\(/.test(remaining))) {
        throw new Error('SVG references must use an in-document fragment.');
    }
}

function addLocalReference(value: string, references: Set<string>) {
    const fragment = value.trim();
    if (!fragment.startsWith('#') || fragment.length === 1) {
        throw new Error('SVG references must use an in-document fragment.');
    }
    try {
        references.add(decodeURIComponent(fragment.slice(1)));
    } catch {
        throw new Error('SVG contains an invalid resource reference.');
    }
}

function readIntrinsicSize(root: Element) {
    const viewBox = root.getAttribute('viewBox');
    let viewBoxSize: { width: number; height: number } | null = null;
    if (viewBox !== null) {
        const match = viewBoxPattern.exec(viewBox.trim());
        if (!match) throw new Error('SVG viewBox must contain four numbers.');
        const [, x, y, width, height] = match.map(Number);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !isPositiveSize(width) || !isPositiveSize(height)) {
            throw new Error('SVG viewBox must have finite, positive dimensions.');
        }
        viewBoxSize = { width, height };
    }

    const width = readViewportLength(root.getAttribute('width'), 'width');
    const height = readViewportLength(root.getAttribute('height'), 'height');
    const ratio = viewBoxSize ? viewBoxSize.width / viewBoxSize.height : null;
    const intrinsicWidth = width ?? (height && ratio ? height * ratio : viewBoxSize?.width ?? 300);
    const intrinsicHeight = height ?? (width && ratio ? width / ratio : viewBoxSize?.height ?? 150);
    if (!isPositiveSize(intrinsicWidth) || !isPositiveSize(intrinsicHeight)) {
        throw new Error('SVG has invalid intrinsic dimensions.');
    }
    return { width: intrinsicWidth, height: intrinsicHeight };
}

function readViewportLength(value: string | null, attribute: string): number | null {
    if (value === null || value.trim() === 'auto') return null;
    const length = viewportLength.exec(value.trim());
    const amount = Number(length?.[1]);
    if (!isPositiveSize(amount)) throw new Error('SVG "' + attribute + '" must be a positive length.');
    const unit = length?.[2]?.toLowerCase() ?? 'px';
    return unit === '%' ? null : amount * absoluteUnits[unit];
}

function isPositiveSize(value: number) {
    return Number.isFinite(value) && value > 0;
}
