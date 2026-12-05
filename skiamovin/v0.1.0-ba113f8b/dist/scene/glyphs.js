import { path, span, text, } from "./nodes.js";
import { segmentUnits } from "./text-effects.js";
const TEXT_KEYS = [
    'fontFamily',
    'fontSize',
    'fontWeight',
    'fontStyle',
    'fontVariations',
    'fontFeatures',
    'lineHeight',
    'letterSpacing',
    'wordSpacing',
    'locale',
    'textAlign',
    'direction',
    'color',
];
function splitProps(options) {
    const t = {};
    const rest = { ...options };
    for (const k of TEXT_KEYS)
        if (k in rest) {
            t[k] = rest[k];
            delete rest[k];
        }
    return [t, rest];
}
/**
 * Text as vector shapes, one per character, word or line, so letters can be outlined, drawn on, distorted, filled
 * with shaders or morphed. Shaped and laid out like a text node, with the same fonts:
 *
 * ```ts
 * textPaths('Hello', { fontSize: 160, each: (g) => path(g.path, { stroke: '#fff', fill: null, trim: { end: t } }) })
 * ```
 */
export function textPaths(content, options = {}) {
    const { by = 'chars', width, each, ...rest } = options;
    const [props, style] = splitProps(rest);
    const color = props.color ?? '#000000';
    const deferred = {
        key: `paths:${JSON.stringify([content, props, by, width])}`,
        load: async () => { },
        layout: ({ paragraph }) => {
            const p = paragraph([content], props, width);
            let starts;
            let texts;
            if (by === 'all') {
                starts = [0];
                texts = [content];
            }
            else if (by === 'lines') {
                const lines = p.getLineMetrics();
                starts = lines.map((l) => l.startIndex);
                texts = lines.map((l) => content.slice(l.startIndex, l.endIndex));
            }
            else {
                const u = segmentUnits(content, by);
                starts = Array.from(u.starts);
                texts = u.texts;
            }
            const paths = p.unitPaths(starts);
            const pieces = paths.map((path, i) => {
                const b = path.computeTightBounds();
                return {
                    path,
                    text: texts[i] ?? '',
                    center: [(b.left + b.right) / 2, (b.top + b.bottom) / 2],
                };
            });
            return { width: width ?? p.maxIntrinsicWidth(), height: p.height(), pieces };
        },
        build: (L) => {
            const full = {
                position: 'absolute',
                inset: { left: 0, top: 0 },
                size: { width: L.width, height: L.height },
            };
            const children = [];
            L.pieces.forEach((piece, index) => {
                const g = { ...piece, index, count: L.pieces.length, color };
                const made = each ? each(g) : path(piece.path, { ...full, fill: color });
                const visit = (c) => {
                    if (!c)
                        return;
                    if (Array.isArray(c))
                        c.forEach(visit);
                    else {
                        const n = c;
                        // Pieces without their own placement cover the whole text box, where their paths belong.
                        children.push(n.style.position === undefined ? { ...n, style: { ...full, ...n.style } } : n);
                    }
                };
                visit(made);
            });
            return { width: L.width, height: L.height, children };
        },
        free: (L) => {
            for (const p of L.pieces)
                p.path.delete();
        },
    };
    return { type: 'box', style, children: [], deferred };
}
/** A font's variable axes, such as `wght` and `wdth`, once the font has loaded (composition fonts always have). */
export function fontAxes(font) {
    return font._loaded()?.variationAxes() ?? [];
}
/**
 * Text whose font axes change per character, for variable font animation:
 *
 * ```ts
 * variableText('Skiamovin', (u) => ({ wght: 300 + 600 * wave(t - u.index * 0.1) }), { fontSize: 120 })
 * ```
 *
 * Each character is shaped with its own axis values, so wider or bolder letters push the others along.
 */
export function variableText(content, axes, options = {}) {
    const { by = 'chars', ...style } = options;
    const u = segmentUnits(content, by);
    const base = style.fontVariations ?? {};
    const spans = [];
    const first = u.starts[0] ?? 0;
    if (first > 0)
        spans.push(span(content.slice(0, first)));
    for (let i = 0; i < u.texts.length; i++)
        spans.push(span(u.texts[i], {
            fontVariations: { ...base, ...axes({ index: i, count: u.texts.length, text: u.texts[i].trim() }) },
        }));
    return text(spans, style);
}
/**
 * Text that fills `width` exactly by setting a variable font axis (`wdth` by default), as Coldtype's fit does.
 * The axis stays within `range`.
 */
export function fitText(content, options) {
    const { width, axis = 'wdth', range, ...rest } = options;
    const [props, style] = splitProps(rest);
    const at = (v) => ({ ...props, fontVariations: { ...props.fontVariations, [axis]: v } });
    const deferred = {
        key: `fit:${JSON.stringify([content, props, width, axis, range])}`,
        load: async () => { },
        layout: ({ measure, paragraph }) => {
            let [lo, hi] = range;
            // Width grows with the axis; bisect to the value that fits.
            for (let i = 0; i < 24; i++) {
                const mid = (lo + hi) / 2;
                if (measure([content], at(mid)).width > width)
                    hi = mid;
                else
                    lo = mid;
            }
            return { value: lo, height: paragraph([content], at(lo)).height() };
        },
        build: (L) => ({
            width,
            height: L.height,
            children: [text(content, { ...at(L.value), size: { width: width + 1 }, maxLines: 1 })],
        }),
    };
    return { type: 'box', style, children: [], deferred };
}
//# sourceMappingURL=glyphs.js.map