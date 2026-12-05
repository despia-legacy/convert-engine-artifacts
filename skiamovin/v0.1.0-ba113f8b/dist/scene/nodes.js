import { BlendMode } from "../core/enums.js";
import { Path, } from "../core/skia.js";
import { tw } from "./tw.js";
const scopes = [];
/** @internal */
export function pushScope(s) {
    scopes.push(s);
}
/** @internal */
export function popScope() {
    scopes.pop();
}
/** @internal */
export function currentScope() {
    const s = scopes[scopes.length - 1];
    if (!s)
        throw new Error('Scene nodes can only be created inside a composition render function.');
    return s;
}
// Builders
/** ∫₀ᵗ f with Simpson's rule, for speed ramps. */
function integrate(f, t) {
    if (t <= 0)
        return 0;
    const n = Math.max(16, Math.ceil(t * 120)) * 2;
    const h = t / n;
    let sum = f(0) + f(t);
    for (let i = 1; i < n; i++)
        sum += f(i * h) * (i % 2 ? 4 : 2);
    return (sum * h) / 3;
}
/** Expands a `class` string into style; keys set directly in the style win over classes. */
function withClass(style) {
    if (!style.class)
        return style;
    const { class: classes, ...rest } = style;
    return { ...tw(classes), ...rest };
}
function flatten(children, out = []) {
    if (!children)
        return out;
    for (const c of children) {
        if (!c)
            continue;
        if (Array.isArray(c))
            flatten(c, out);
        else
            out.push(c);
    }
    return out;
}
export function box(style = {}, children) {
    style = withClass(style);
    return { type: 'box', style, children: flatten(children) };
}
export function span(content, style = {}) {
    return { __span: true, text: content, style };
}
const TEXT_KEYS = new Set([
    'fontFamily',
    'fontSize',
    'fontWeight',
    'fontStyle',
    'fontVariations',
    'fontFeatures',
    'color',
    'letterSpacing',
    'wordSpacing',
    'lineHeight',
    'textAlign',
    'textDecoration',
    'textShadow',
    'stroke',
    'maxLines',
    'ellipsis',
    'locale',
    'direction',
    'visibleGraphemes',
    'split',
    'warp',
]);
export function text(content, style = {}) {
    style = withClass(style);
    const t = {};
    const s = {};
    for (const [k, v] of Object.entries(style))
        (TEXT_KEYS.has(k) ? t : s)[k] = v;
    return {
        type: 'text',
        content: typeof content === 'string' ? [content] : [...content],
        text: t,
        style: s,
        children: [],
    };
}
export function image(source, style = {}) {
    style = withClass(style);
    const { fit = 'fill', objectPosition, sampling, ...rest } = style;
    return {
        type: 'image',
        source,
        fit,
        objectPosition,
        sampling,
        localTime: currentScope().ctx.timestamp,
        style: rest,
        children: [],
    };
}
export function video(media, style = {}) {
    style = withClass(style);
    const { fit = 'fill', trim, playbackRate = 1, loop = false, volume = 1, speed, muted: _muted, ...rest } = style;
    const muted = style.muted === true || speed !== undefined;
    const scope = currentScope();
    const start = trim?.start ?? 0;
    let sourceTime = start + (speed ? integrate(speed, scope.ctx.timestamp) : scope.ctx.timestamp * playbackRate);
    if (sourceTime < start)
        sourceTime = start;
    const end = trim?.end;
    if (end !== undefined && sourceTime >= end)
        sourceTime = loop ? start + ((sourceTime - start) % (end - start)) : end - 1e-6;
    const clip = muted
        ? undefined
        : {
            media,
            absStart: scope.absStart,
            absEnd: scope.absEnd,
            trimStart: start,
            trimEnd: end ?? Infinity,
            playbackRate,
            loop,
            volume,
            duck: 0,
        };
    return { type: 'video', media, fit, sourceTime, muted, audio: clip, style: rest, children: [] };
}
export function audio(media, options = {}) {
    const scope = currentScope();
    const clip = {
        role: options.role,
        duck: options.duck ?? (options.role === 'music' ? 12 : 0),
        media,
        absStart: scope.absStart,
        absEnd: scope.absEnd,
        trimStart: options.trim?.start ?? 0,
        trimEnd: options.trim?.end ?? Infinity,
        playbackRate: options.playbackRate ?? 1,
        loop: options.loop ?? false,
        volume: options.volume ?? 1,
    };
    return { type: 'audio', clip, style: { display: 'none' }, children: [] };
}
export function lottie(asset, style = {}) {
    style = withClass(style);
    const { fit = 'contain', time, progress, loop, overrides, ...rest } = style;
    const scope = currentScope();
    let t = time ?? scope.ctx.timestamp;
    if (progress !== undefined)
        t = -1 - progress; // negative values encode progress, resolved when drawing
    return { type: 'lottie', asset, fit, time: loop ? -(1e9 + t) : t, overrides, style: rest, children: [] };
}
export function svg(asset, style = {}) {
    style = withClass(style);
    const { fit = 'contain', attributes, ...rest } = style;
    return { type: 'svg', asset, fit, attributes, style: rest, children: [] };
}
export function shader(effect, style = {}) {
    style = withClass(style);
    const { uniforms = {}, children = {}, ...rest } = style;
    const scope = currentScope();
    const ctx = scope.ctx;
    const auto = {
        iTime: ctx.timestamp,
        iFrame: ctx.frame,
        iProgress: ctx.duration > 0 && Number.isFinite(ctx.duration) ? Math.min(1, ctx.timestamp / ctx.duration) : 0,
    };
    return {
        type: 'shader',
        effect,
        uniforms: { ...auto, ...uniforms },
        shaderChildren: children,
        style: rest,
        children: [],
    };
}
export function draw(fn, style = {}) {
    style = withClass(style);
    return { type: 'draw', fn, ctx: currentScope().ctx, style, children: [] };
}
const parsedPaths = new Map();
/** Parses SVG path data once and reuses it. */
export function pathFromSVG(d) {
    let p = parsedPaths.get(d);
    if (!p) {
        const parsed = Path.fromSVG(d);
        if (!parsed)
            throw new SyntaxError(`path: invalid SVG path data '${d.slice(0, 40)}'`);
        p = parsed;
        if (parsedPaths.size > 500) {
            const oldest = parsedPaths.keys().next().value;
            parsedPaths.delete(oldest);
        }
        parsedPaths.set(d, p);
    }
    return p;
}
/**
 * A vector path, from SVG path data or a `Path`. Its coordinates are in the node's own space; the node's size
 * defaults to the right and bottom edges of the path.
 */
export function path(d, style = {}) {
    style = withClass(style);
    const p = typeof d === 'string' ? pathFromSVG(d) : d;
    const { fill, stroke, strokeWidth, strokeCap, strokeJoin, dash, trim, arrow, ...rest } = style;
    if (!rest.size) {
        const b = p.computeTightBounds();
        rest.size = { width: Math.max(0, b.right), height: Math.max(0, b.bottom) };
    }
    return {
        type: 'path',
        path: p,
        fill,
        stroke,
        strokeWidth,
        strokeCap,
        strokeJoin,
        dash,
        trim,
        arrow,
        style: rest,
        children: [],
    };
}
/**
 * An adjustment layer: grades, effects or blur applied to everything beneath it (earlier siblings and what's
 * behind its parent), inside its own box. Full size by default.
 */
export function adjustmentLayer(adjust, style = {}) {
    return {
        type: 'box',
        style: { position: 'absolute', inset: 0, size: { width: '100%', height: '100%' }, ...style, backdrop: adjust },
        children: [],
    };
}
/**
 * A clipping mask, as in Photoshop: `layers` are drawn only where `base` is, keeping its shape. For a photo
 * inside text: `clipTo(text('SALE', ...), image(photo, ...))`.
 */
export function clipTo(base, ...layers) {
    const over = flatten(layers).map((l) => ({
        ...l,
        style: { position: 'absolute', inset: 0, ...l.style, blendMode: BlendMode.SrcATop },
    }));
    return { type: 'box', style: { isolate: true }, children: [base, ...over] };
}
/** Shows content during `[start, end)` seconds with local time. */
export function sequence(range, render) {
    const scope = currentScope();
    const t = scope.ctx.timestamp;
    const end = range.end ?? Infinity;
    const exitDur = Math.max(0, range.exit ?? 0);
    if (t < range.start || t >= end + exitDur)
        return null;
    const parentDur = scope.ctx.duration;
    const duration = Number.isFinite(end) ? end - range.start : parentDur - range.start;
    const localT = range.time ? range.time(t - range.start) : t - range.start;
    const local = {
        ...scope.ctx,
        timestamp: localT,
        frame: Math.round(localT * scope.ctx.frameRate),
        duration,
        exit: t >= end && exitDur > 0 ? Math.min(1, (t - end) / exitDur) : 0,
    };
    pushScope({
        ctx: local,
        absStart: scope.absStart + range.start,
        absEnd: Math.min(scope.absEnd, scope.absStart + end + exitDur),
    });
    try {
        const c = render(local);
        const nodes = flatten([c]);
        if (nodes.length === 1)
            return nodes[0];
        return {
            type: 'box',
            style: { position: 'absolute', inset: 0, size: { width: '100%', height: '100%' } },
            children: nodes,
        };
    }
    finally {
        popScope();
    }
}
/**
 * Blends from one scene to another with a gl-transitions shader. `progress` 0 shows `from`, 1 shows `to`.
 * Both scenes render at the node's size.
 */
export function transition(name, progress, from, to, options = {}) {
    const { params = {}, textures = {}, ...style } = options;
    const uniforms = { progress: Math.min(1, Math.max(0, progress)) };
    for (const [k, v] of Object.entries(params))
        uniforms[k] = typeof v === 'boolean' ? (v ? 1 : 0) : v;
    const full = { size: { width: '100%', height: '100%' } };
    return {
        type: 'shader',
        effect: '',
        transition: name,
        uniforms,
        shaderChildren: { _from: box(full, [from]), _to: box(full, [to]), ...textures },
        style: { size: { width: '100%', height: '100%' }, ...style },
        children: [],
    };
}
/** Plays items one after another. Negative `offset` overlaps an item with the previous one. */
export function series(ctx, items) {
    let start = 0;
    const out = [];
    const starts = [];
    for (const item of items) {
        start += item.offset ?? 0;
        starts.push(start);
        start += item.duration;
    }
    // Inside a transition window, blend the two items around the cut.
    for (let i = 0; i < items.length - 1; i++) {
        const tr = items[i].transition;
        if (!tr || tr.duration <= 0)
            continue;
        const cut = starts[i] + items[i].duration;
        const a = cut - tr.duration / 2, b = cut + tr.duration / 2;
        if (ctx.timestamp >= a && ctx.timestamp < b) {
            let p = (ctx.timestamp - a) / (b - a);
            if (tr.easing)
                p = tr.easing(p);
            const at = (k) => {
                const s = starts[k], d = items[k].duration;
                return sequence({ start: s, end: s + d + tr.duration }, (c) => items[k].render({ ...c, timestamp: Math.min(Math.max(c.timestamp, 0), d) }));
            };
            const from = at(i);
            const to = sequence({ start: starts[i + 1] - tr.duration, end: starts[i + 1] + items[i + 1].duration }, (c) => items[i + 1].render({
                ...c,
                timestamp: Math.max(0, c.timestamp - tr.duration),
                duration: items[i + 1].duration,
            }));
            return transition(tr.name, p, from, to, { params: tr.params, position: 'absolute', inset: 0 });
        }
    }
    for (let i = 0; i < items.length; i++) {
        const s = starts[i], end = s + items[i].duration;
        if (ctx.timestamp >= s && ctx.timestamp < end) {
            const n = sequence({ start: s, end }, items[i].render);
            if (n)
                out.push(n);
        }
    }
    if (!out.length)
        return null;
    if (out.length === 1)
        return out[0];
    return {
        type: 'box',
        style: { position: 'absolute', inset: 0, size: { width: '100%', height: '100%' } },
        children: out.map((n) => ({ ...n, style: { position: 'absolute', inset: 0, ...n.style } })),
    };
}
export function linearGradient(angleDeg, stops) {
    return { __gradient: 'linear', angle: angleDeg, stops };
}
export function radialGradient(stops, options = {}) {
    return { __gradient: 'radial', stops, center: options.center, radius: options.radius };
}
//# sourceMappingURL=nodes.js.map