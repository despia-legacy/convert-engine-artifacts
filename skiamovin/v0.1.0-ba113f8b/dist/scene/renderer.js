// Renders a composition frame: builds the node tree, lays it out with Taffy, and draws it with Skia.
import { VideoSampleSink } from 'mediabunny';
import { toColor4f, toColorInt } from "../core/color.js";
import { BLEND_MODE_NAMES, BlendMode, BlurStyle, ClipOp, ColorSpace, ColorType, PaintStyle, StrokeCap, StrokeJoin, TileMode, } from "../core/enums.js";
import { M44, Matrix, Rect, RRect } from "../core/geometry.js";
import { _sharedGlCanvas, gpu } from "../core/gpu.js";
import { colorFilters, ImageInfo, imageFilters, maskFilters, Paint, Path, PictureRecorder, pathEffects, RuntimeEffect, Shader, surfaces, } from "../core/skia.js";
import { FontMgr, FontStyle, textlayout } from "../core/text.js";
import { borrowImageFromVideoSample, drawFit } from "../media/index.js";
import { TaffyTree } from "../taffy/index.js";
import { FontAsset, ImageAsset, LottieAsset, SvgAsset } from "./assets.js";
import { buildEffects, buildGlass, buildLayerStyle } from "./effects.js";
import { lutAssetsOf, resolveGrades } from "./grading.js";
import { popScope, pushScope, } from "./nodes.js";
import { springPath, springSettlingTime, springs } from "./physics.js";
import { segmentUnits } from "./text-effects.js";
import { loadTransitions, transitionProgram } from "./transitions.js";
const LAYOUT_KEYS = new Set([
    'display',
    'boxSizing',
    'position',
    'inset',
    'size',
    'minSize',
    'maxSize',
    'aspectRatio',
    'margin',
    'padding',
    'border',
    'overflow',
    'scrollbarWidth',
    'alignItems',
    'alignSelf',
    'justifyItems',
    'justifySelf',
    'alignContent',
    'justifyContent',
    'gap',
    'rowGap',
    'columnGap',
    'flexDirection',
    'flexWrap',
    'flexBasis',
    'flexGrow',
    'flexShrink',
    'gridTemplateColumns',
    'gridTemplateRows',
    'gridAutoColumns',
    'gridAutoRows',
    'gridAutoFlow',
    'gridRow',
    'gridColumn',
    'gridTemplateAreas',
    'gridArea',
    'textAlign',
]);
function layoutStyle(s) {
    const out = {};
    for (const k in s)
        if (LAYOUT_KEYS.has(k) && s[k] !== undefined)
            out[k] = s[k];
    return out;
}
class LruCache {
    max;
    #m = new Map();
    constructor(max) {
        this.max = max;
    }
    get(k) {
        const v = this.#m.get(k);
        if (v !== undefined) {
            this.#m.delete(k);
            this.#m.set(k, v);
        }
        return v;
    }
    set(k, v) {
        this.#m.set(k, v);
        while (this.#m.size > this.max) {
            const [fk, fv] = this.#m.entries().next().value;
            this.#m.delete(fk);
            fv.delete?.();
        }
    }
    clear() {
        for (const v of this.#m.values())
            v.delete?.();
        this.#m.clear();
    }
}
/** Decoded video frames as Skia images, at any timestamp. */
class VideoFrameProvider {
    #sink;
    #iter = null;
    #cur = null;
    #pending = null;
    #ctx;
    constructor(track, ctx) {
        this.#sink = new VideoSampleSink(track);
        this.#ctx = ctx;
    }
    async #take(s) {
        // The image may share the decoder's memory, so keep the sample open until it is replaced.
        const { image, borrowed } = await borrowImageFromVideoSample(s, this.#ctx);
        this.#cur?.image.delete();
        this.#cur?.sample?.close();
        this.#cur = { ts: s.timestamp, end: s.timestamp + (s.duration || 1 / 30), image, sample: borrowed ? s : null };
        if (!borrowed)
            s.close();
    }
    async imageAt(t) {
        const eps = 1e-6;
        const cur = this.#cur;
        if (cur && t >= cur.ts - eps && t < cur.end - eps)
            return cur.image;
        if (!this.#iter || !cur || t < cur.ts - eps || t > cur.end + 2) {
            await this.#iter?.return?.();
            this.#pending?.close();
            this.#pending = null;
            this.#iter = this.#sink.samples(Math.max(0, t))[Symbol.asyncIterator]();
        }
        for (;;) {
            const s = this.#pending ?? (await this.#iter.next()).value ?? null;
            this.#pending = null;
            if (!s)
                return this.#cur?.image ?? null; // past the end: hold the last frame
            const end = s.timestamp + (s.duration || 1 / 30);
            if (!this.#cur || end > t + eps || s.timestamp <= t + eps) {
                if (s.timestamp > t + eps && this.#cur && this.#cur.ts <= t) {
                    // `s` is in the future; keep it for later and show the current frame.
                    this.#pending = s;
                    return this.#cur.image;
                }
                await this.#take(s);
                if (this.#cur.end > t + eps)
                    return this.#cur.image;
            }
            else
                s.close();
        }
    }
    async dispose() {
        await this.#iter?.return?.();
        this.#pending?.close();
        this.#cur?.image.delete();
        this.#cur?.sample?.close();
    }
}
function pct(v, ref, dflt) {
    if (v === undefined)
        return dflt;
    if (typeof v === 'number')
        return v;
    if (v.endsWith('%'))
        return (parseFloat(v) / 100) * ref;
    return parseFloat(v);
}
export class FrameRenderer {
    comp;
    props;
    outWidth;
    outHeight;
    fit;
    gpuChoice;
    context = null;
    surface = null;
    /** Output surfaces used in turn on macOS, so the encoder reads frames without copying. */
    #ring = [];
    #accum = null;
    #ringIndex = 0;
    #encode;
    #captureWanted;
    #glCanvas = null;
    /** Web capture mode: the frame just rendered, as an ImageBitmap. The caller takes ownership. */
    lastBitmap = null;
    duration = 0;
    #tree = new TaffyTree();
    #fonts = new textlayout.FontCollection();
    #provider = new textlayout.TypefaceFontProvider();
    #defaultFamily = null;
    #paragraphs = new LruCache(400);
    #effects = new Map();
    #pictures = new LruCache(64);
    #videos = new Map();
    #videoTracks = new Map();
    #videoCounter = new Map();
    #paint = new Paint();
    #deferred = new Map();
    #initialized = false;
    constructor(comp, options = {}) {
        this.comp = comp;
        this.props = { ...comp.defaultProps, ...(options.props ?? {}) };
        this.outWidth = options.width ?? comp.width;
        this.outHeight = options.height ?? comp.height;
        this.fit = options.fit ?? 'fill';
        this.gpuChoice = options.gpu ?? 'auto';
        this.#encode = options.encode ?? false;
        this.#captureWanted = options.capture ?? options.encode ?? false;
        this.#tree.disableRounding();
    }
    get backend() {
        return this.context?.backend() ?? 'raster';
    }
    async init() {
        if (this.#initialized)
            return;
        this.#initialized = true;
        this.duration = await this.comp.computeDuration(this.props);
        for (const f of this.comp.fonts) {
            const tf = await f.getTypeface();
            const fam = await f.getFamilyName();
            this.#provider.registerTypeface(tf, fam);
            this.#defaultFamily ??= fam;
        }
        this.#fonts.setAssetFontManager(this.#provider);
        this.#fonts.setDefaultFontManager(FontMgr.default());
        this.#fonts.enableFontFallback();
        if (this.gpuChoice !== 'raster') {
            this.context = gpu.directContexts.makeDefault();
        }
        if (this.#encode && this.context && this.context.backend() === 'metal') {
            for (let i = 0; i < FrameRenderer.RING; i++) {
                const s = gpu.surfaces.renderTarget(this.context, gpu.Budgeted.Yes, new ImageInfo(this.outWidth, this.outHeight, ColorType.N32, 2, colorSpaceCode(this.comp.colorSpace)), { encoderCompatible: true });
                if (!s?.isEncoderCompatible()) {
                    s?.delete();
                    break;
                }
                this.#ring.push(s);
            }
            if (this.#ring.length < FrameRenderer.RING) {
                for (const s of this.#ring)
                    s.delete();
                this.#ring = [];
            }
        }
        // On the web, draw straight into the WebGL canvas and pass frames on as ImageBitmaps.
        if (!this.#ring.length &&
            this.#captureWanted &&
            this.context?.backend() !== 'metal' &&
            this.context &&
            typeof OffscreenCanvas !== 'undefined') {
            const canvas = _sharedGlCanvas();
            if (canvas) {
                canvas.width = this.outWidth;
                canvas.height = this.outHeight;
                const s = gpu.surfaces._wrapCanvasFramebuffer(this.context, this.outWidth, this.outHeight);
                if (s) {
                    this.#glCanvas = canvas;
                    this.surface = s;
                }
            }
        }
        this.surface ??= this.#ring[0] ?? this.#makeSurface(this.outWidth, this.outHeight);
    }
    /** True when frames are captured as ImageBitmaps (web with WebGL). */
    get captures() {
        return this.#glCanvas !== null;
    }
    /** Number of output surfaces, so the encoder can work on some while the next is drawn. */
    static RING = 8;
    /** For `videoSampleFromSurface`: how many frames may still be encoding when the next one is drawn. */
    get maxInFlight() {
        return this.#ring.length ? FrameRenderer.RING - 2 : 0;
    }
    #makeSurface(w, h, linear = false) {
        const cs = linear ? ColorSpace.LinearSRGB : colorSpaceCode(this.comp.colorSpace);
        const info = new ImageInfo(w, h, linear ? ColorType.RGBA_F16 : ColorType.N32, 2, cs);
        const s = this.context
            ? gpu.surfaces.renderTarget(this.context, gpu.Budgeted.Yes, info, { sampleCount: 1 })
            : surfaces.raster(info);
        if (!s)
            throw new Error(`could not allocate a ${w}x${h} surface`);
        return s;
    }
    /** Runs the user's render function for `timestamp`. */
    buildTree(timestamp) {
        const ctx = {
            timestamp,
            duration: this.duration,
            frame: Math.round(timestamp * this.comp.frameRate),
            frameRate: this.comp.frameRate,
            width: this.comp.width,
            height: this.comp.height,
            props: this.props,
            events: this.comp.events,
            exit: 0,
        };
        pushScope({ ctx, absStart: 0, absEnd: this.duration });
        try {
            const out = [];
            const walk = (c) => {
                if (!c)
                    return;
                if (Array.isArray(c))
                    c.forEach(walk);
                else
                    out.push(c);
            };
            walk(this.comp.render(ctx));
            this.#expandDeferred(out);
            return out;
        }
        finally {
            popScope();
        }
    }
    /** Audible clips present at `timestamp`. */
    collectAudio(timestamp) {
        const clips = [];
        const visit = (n) => {
            if (n.type === 'audio')
                clips.push(n.clip);
            if (n.type === 'video' && n.audio)
                clips.push(n.audio);
            n.children.forEach(visit);
            if (n.style.mask)
                visit(n.style.mask);
            if (n.type === 'shader')
                for (const c of Object.values(n.shaderChildren))
                    if (c && typeof c === 'object' && 'type' in c)
                        visit(c);
        };
        this.buildTree(timestamp).forEach(visit);
        return clips;
    }
    /** Renders one frame into `this.surface`. */
    async renderFrame(timestamp) {
        await this.init();
        this.#frame = Math.round(timestamp * this.comp.frameRate);
        if (this.#ring.length)
            this.surface = this.#ring[this.#ringIndex++ % this.#ring.length];
        const glCanvas = this.#glCanvas;
        if (glCanvas && (glCanvas.width !== this.outWidth || glCanvas.height !== this.outHeight)) {
            // The canvas is shared per thread; another renderer may have resized it.
            glCanvas.width = this.outWidth;
            glCanvas.height = this.outHeight;
        }
        const blur = this.comp.motionBlur;
        const samples = blur && blur.shutter > 0 ? Math.max(1, Math.round(blur.samples ?? 8)) : 1;
        if (blur && samples > 1) {
            // Average moments spread over the time the shutter is open, centered on the frame, in linear light and half
            // floats so the result doesn't band.
            const exposure = blur.shutter / 360 / this.comp.frameRate;
            this.#accum ??= this.#makeSurface(this.outWidth, this.outHeight, true);
            const acc = this.#accum.canvas();
            acc.clear(0);
            const add = new Paint().setBlendMode(BlendMode.Plus).setAlphaf(1 / samples);
            for (let i = 0; i < samples; i++) {
                await this.#drawScene(timestamp + exposure * ((i + 0.5) / samples - 0.5));
                const img = this.surface.imageSnapshot();
                acc.drawImage(img, [0, 0], add);
                img.delete();
            }
            add.delete();
            const out = this.surface.canvas();
            out.clear(0);
            const img = this.#accum.imageSnapshot();
            out.drawImage(img, [0, 0]);
            img.delete();
        }
        else
            await this.#drawScene(timestamp);
        this.surface.flushAndSubmit();
        if (glCanvas) {
            // Synchronously after drawing, so no other renderer on this thread can touch the canvas in between.
            this.lastBitmap?.close();
            this.lastBitmap = glCanvas.transferToImageBitmap();
        }
        return this.surface;
    }
    async #drawScene(timestamp) {
        const nodes = this.buildTree(timestamp);
        await this.#prepare(nodes);
        const canvas = this.surface.canvas();
        canvas.clear(this.comp.background ?? 0);
        canvas.save();
        const sx = this.outWidth / this.comp.width, sy = this.outHeight / this.comp.height;
        if (this.fit === 'fill')
            canvas.scale([sx, sy]);
        else {
            const s = this.fit === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
            canvas.translate([(this.outWidth - this.comp.width * s) / 2, (this.outHeight - this.comp.height * s) / 2]);
            canvas.scale([s, s]);
        }
        const root = {
            type: 'box',
            style: { size: { width: this.comp.width, height: this.comp.height } },
            children: nodes,
        };
        this.#videoCounter.clear();
        await this.#paintTree(canvas, root, this.comp.width, this.comp.height, true);
        canvas.restore();
    }
    // Loading assets and video frames
    async #prepare(nodes) {
        const loads = [];
        const visit = (n) => {
            if (n.type === 'image' && n.source instanceof ImageAsset && !n.source._loaded())
                loads.push(n.source._get());
            if (n.type === 'svg' && !n.asset._loaded())
                loads.push(n.asset._get());
            if (n.type === 'lottie')
                loads.push(n.asset._get());
            if (n.type === 'video' && !this.#videoTracks.has(n.media)) {
                const m = n.media;
                loads.push((async () => this.#videoTracks.set(n.media, typeof m.getPrimaryVideoTrack === 'function' ? await m.getPrimaryVideoTrack() : m))());
            }
            if (n.type === 'shader' && n.transition)
                loads.push(loadTransitions());
            if (n.type === 'box' && n.deferred && !this.#deferred.has(n.deferred.key))
                loads.push(n.deferred.load());
            if (n.type === 'shader')
                for (const c of Object.values(n.shaderChildren)) {
                    if (c instanceof ImageAsset && !c._loaded())
                        loads.push(c._get());
                    else if (c && typeof c === 'object' && 'type' in c)
                        visit(c);
                }
            if (n.style.mask)
                visit(n.style.mask);
            for (const lutAsset of lutAssetsOf(n.style.grade))
                if (!lutAsset._loaded())
                    loads.push(lutAsset._get());
            n.children.forEach(visit);
        };
        nodes.forEach(visit);
        await Promise.all(loads);
        this.#expandDeferred(nodes);
    }
    /** Fills deferred boxes (diagrams, code) with their children, laying each one out once. */
    #expandDeferred(nodes) {
        const paragraph = (content, props, width = 1e6) => {
            const p = this.#paragraphFor({ type: 'text', content, text: props, style: {}, children: [] });
            p.layout(width);
            return p;
        };
        const tools = {
            measure: (content, props) => {
                const p = paragraph(content, props);
                return { width: p.maxIntrinsicWidth(), baseline: p.alphabeticBaseline() };
            },
            paragraph,
        };
        const visit = (n) => {
            const d = n.type === 'box' ? n.deferred : undefined;
            if (d && n.children.length === 0) {
                let entry = this.#deferred.get(d.key);
                if (!entry) {
                    const layout = d.layout(tools);
                    // Not loaded yet: `#prepare` loads it and expands again.
                    if (layout === null)
                        return;
                    if (this.#deferred.size >= 64) {
                        const [oldKey, old] = this.#deferred.entries().next().value;
                        old.free?.(old.layout);
                        this.#deferred.delete(oldKey);
                    }
                    entry = { layout, free: d.free?.bind(d) };
                    this.#deferred.set(d.key, entry);
                }
                const built = d.build(entry.layout);
                n.style = { size: { width: built.width, height: built.height }, ...n.style };
                n.children = built.children;
                return;
            }
            n.children.forEach(visit);
        };
        nodes.forEach(visit);
    }
    async #videoImage(media, t) {
        const track = this.#videoTracks.get(media);
        if (!track)
            return null;
        const idx = this.#videoCounter.get(track) ?? 0;
        this.#videoCounter.set(track, idx + 1);
        const key = `${track.id ?? 0}:${idx}:${this.#trackKey(track)}`;
        let p = this.#videos.get(key);
        if (!p) {
            p = new VideoFrameProvider(track, this.context);
            this.#videos.set(key, p);
        }
        return p.imageAt(t);
    }
    #trackIds = new WeakMap();
    #trackCounter = 0;
    #trackKey(o) {
        let v = this.#trackIds.get(o);
        if (v === undefined) {
            v = ++this.#trackCounter;
            this.#trackIds.set(o, v);
        }
        return v;
    }
    // Layout
    #paragraphFor(n) {
        const key = JSON.stringify([n.content, n.text, this.#defaultFamily], (_k, v) => v && typeof v === 'object' && 'handle' in v ? `#${v.handle}` : v);
        let p = this.#paragraphs.get(key);
        if (!p) {
            p = this.#buildParagraph(n.content, n.text);
            this.#paragraphs.set(key, p);
        }
        return p;
    }
    #textStyle(t, hidden = false) {
        const s = new textlayout.TextStyle();
        const fams = t.fontFamily
            ? typeof t.fontFamily === 'string'
                ? [t.fontFamily]
                : [...t.fontFamily]
            : this.#defaultFamily
                ? [this.#defaultFamily]
                : [];
        if (fams.length)
            s.setFontFamilies(fams);
        s.setFontSize(t.fontSize ?? 16);
        const weight = t.fontWeight === 'bold' ? 700 : t.fontWeight === 'normal' || t.fontWeight === undefined ? 400 : t.fontWeight;
        s.setFontStyle(new FontStyle(weight, 5, t.fontStyle === 'italic' ? 1 : 0));
        const variations = { ...(t.fontWeight !== undefined ? { wght: weight } : {}), ...(t.fontVariations ?? {}) };
        if (Object.keys(variations).length)
            s.setFontArguments({ variationDesignPosition: variations });
        if (t.fontFeatures)
            s.setFontFeatures(t.fontFeatures);
        if (t.lineHeight !== undefined)
            s.setHeight(t.lineHeight);
        if (t.letterSpacing !== undefined)
            s.setLetterSpacing(t.letterSpacing);
        if (t.wordSpacing !== undefined)
            s.setWordSpacing(t.wordSpacing);
        if (t.locale)
            s.setLocale(t.locale);
        if (t.textDecoration && t.textDecoration !== 'none') {
            const bits = { underline: 1, overline: 2, 'line-through': 4 }[t.textDecoration];
            s.setDecoration(bits, 0, typeof t.color === 'number' || typeof t.color === 'string' ? t.color : 0xff000000);
        }
        if (t.textShadow) {
            const list = Array.isArray(t.textShadow) ? t.textShadow : [t.textShadow];
            s.setShadows(list.map((sh) => ({ color: sh.color, offset: sh.offset, blurSigma: (sh.blur ?? 0) / 2 })));
        }
        const fg = new Paint().setAntiAlias(true);
        if (hidden)
            fg.setColor(0);
        else if (t.color instanceof Shader)
            fg.setShader(t.color);
        else
            fg.setColor(t.color ?? 0xff000000);
        if (t.stroke && !hidden) {
            // Draw the stroke together with the fill.
            fg.setStyle(PaintStyle.StrokeAndFill).setStrokeWidth(t.stroke.width);
        }
        s.setForegroundPaint(fg);
        return s;
    }
    #buildParagraph(content, t) {
        const ps = new textlayout.ParagraphStyle();
        ps.setTextStyle(this.#textStyle(t));
        const align = { left: 0, right: 1, center: 2, justify: 3, start: 4, end: 5 }[t.textAlign ?? 'start'];
        ps.setTextAlign(align);
        if (t.direction === 'rtl')
            ps.setTextDirection(1);
        if (this.comp.textRendering !== 'native')
            ps.turnHintingOff();
        if (t.maxLines)
            ps.setMaxLines(t.maxLines);
        if (t.ellipsis)
            ps.setEllipsis(t.ellipsis);
        ps.setApplyRoundingHack(false);
        const b = new textlayout.ParagraphBuilder(ps, this.#fonts);
        // For `visibleGraphemes`, lay out all the text and draw the hidden part transparent so nothing moves.
        let remaining = t.visibleGraphemes ?? Infinity;
        const seg = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter() : null;
        const pushRun = (text, style) => {
            if (remaining === Infinity) {
                b.pushStyle(this.#textStyle(style)).addText(text).pop();
                return;
            }
            const graphemes = seg ? [...seg.segment(text)].map((g) => g.segment) : [...text];
            const vis = graphemes.slice(0, Math.max(0, remaining)).join('');
            const hid = graphemes.slice(Math.max(0, remaining)).join('');
            remaining -= graphemes.length;
            if (vis)
                b.pushStyle(this.#textStyle(style)).addText(vis).pop();
            if (hid)
                b.pushStyle(this.#textStyle(style, true)).addText(hid).pop();
        };
        for (const c of content) {
            if (typeof c === 'string')
                pushRun(c, t);
            else
                pushRun(c.text, { ...t, ...c.style });
        }
        const p = b.build();
        b.delete();
        ps.delete();
        return p;
    }
    #intrinsic(n) {
        if (n.type === 'image') {
            const img = n.source instanceof ImageAsset ? n.source._loaded()?.image : n.source;
            return img ? [img.width(), img.height()] : null;
        }
        if (n.type === 'svg') {
            const d = n.asset._loaded()?.dom.intrinsicSize();
            if (!d)
                return null;
            return [d.width || d.viewBox?.[2] || 0, d.height || d.viewBox?.[3] || 0];
        }
        if (n.type === 'video') {
            const tr = this.#videoTracks.get(n.media);
            return tr ? [tr.squarePixelWidth || tr.codedWidth, tr.squarePixelHeight || tr.codedHeight] : null;
        }
        return null;
    }
    /** Lays out `root` within w×h; returns boxes relative to each node's parent. */
    #layout(root, w, h) {
        const t = this.#tree;
        t.clear();
        const ids = new Map();
        const build = (n) => {
            const kids = n.children.map(build);
            const st = layoutStyle(n.style);
            const id = kids.length ? t.newWithChildren(st, kids) : t.newLeaf(st);
            if (n.type === 'text')
                t._setParagraphContext(id, this.#paragraphFor(n).handle);
            else if (!kids.length) {
                const s = this.#intrinsic(n);
                if (s)
                    t._setIntrinsicContext(id, s[0], s[1]);
            }
            ids.set(n, id);
            return id;
        };
        const rootId = build(root);
        t.computeLayout(rootId, { width: w, height: h });
        if (typeof process !== 'undefined' && process.env?.SKIAMOVIN_DEBUG_LAYOUT)
            console.log(t.treeToString(rootId));
        const out = new Map();
        for (const [n, id] of ids) {
            const l = t.layout(id);
            out.set(n, {
                x: l.location.x,
                y: l.location.y,
                width: l.size.width,
                height: l.size.height,
                inset: [
                    l.padding.left + l.border.left,
                    l.padding.top + l.border.top,
                    l.padding.right + l.border.right,
                    l.padding.bottom + l.border.bottom,
                ],
            });
        }
        return out;
    }
    // Layout animation
    /** Per frame: layout boxes of nodes with a `layoutId`, relative to their nearest animated ancestor. */
    #layoutHistory = new Map();
    /** Offsets to draw animated nodes at this frame. */
    #layoutOffsets = new Map();
    /** Boxes of nodes with a `layoutId`, relative to their nearest ancestor that also has one. */
    #layoutBoxes(root, boxes) {
        const out = new Map();
        const walk = (n, ax, ay, rx, ry, parent) => {
            const b = boxes.get(n);
            if (!b)
                return;
            const x = ax + b.x, y = ay + b.y;
            let px = rx, py = ry, p = parent;
            const id = n.style.layoutId;
            if (id) {
                out.set(id, {
                    x: x - rx,
                    y: y - ry,
                    w: b.width,
                    h: b.height,
                    parent,
                    node: n,
                    spring: n.style.layoutTransition,
                });
                px = x;
                py = y;
                p = id;
            }
            for (const c of n.children)
                walk(c, x, y, px, py, p);
        };
        walk(root, 0, 0, 0, 0, null);
        return out;
    }
    /** Layout-only pass for another moment, for layout animation history. */
    async #layoutAt(frame) {
        const cached = this.#layoutHistory.get(frame);
        if (cached)
            return cached;
        const nodes = this.buildTree(frame / this.comp.frameRate);
        await this.#prepare(nodes);
        const root = {
            type: 'box',
            style: { size: { width: this.comp.width, height: this.comp.height } },
            children: nodes,
        };
        const found = this.#layoutBoxes(root, this.#layout(root, this.comp.width, this.comp.height));
        const plain = new Map();
        for (const [k, v] of found)
            plain.set(k, { x: v.x, y: v.y, w: v.w, h: v.h, parent: v.parent, spring: v.spring });
        this.#remember(frame, plain);
        return plain;
    }
    #remember(frame, boxes) {
        if (this.#layoutHistory.size > 900)
            this.#layoutHistory.delete(this.#layoutHistory.keys().next().value);
        this.#layoutHistory.set(frame, boxes);
    }
    async #animateLayout(root, boxes) {
        this.#layoutOffsets.clear();
        const now = this.#layoutBoxes(root, boxes);
        if (!now.size)
            return;
        const frame = this.#frame;
        const fps = this.comp.frameRate;
        const plain = new Map();
        for (const [k, v] of now)
            plain.set(k, { x: v.x, y: v.y, w: v.w, h: v.h, parent: v.parent, spring: v.spring });
        this.#remember(frame, plain);
        // Look back far enough for the slowest spring in use to settle.
        let settle = 0;
        for (const v of now.values())
            settle = Math.max(settle, springSettlingTime(v.spring ?? springs.smooth, 0.002));
        const back = Math.min(frame, Math.ceil(settle * fps) + 1);
        const history = [];
        for (let f = frame - back; f < frame; f++)
            history.push(await this.#layoutAt(f));
        history.push(plain);
        const t = frame / fps;
        for (const [id, cur] of now) {
            const targets = { x: [], y: [], w: [], h: [] };
            let prev;
            let first;
            history.forEach((frameBoxes, i) => {
                const bx = frameBoxes.get(id);
                if (!bx)
                    return;
                first ??= bx;
                const at = (frame - back + i) / fps;
                for (const k of ['x', 'y', 'w', 'h']) {
                    if (prev && Math.abs(prev[k] - bx[k]) > 0.01)
                        targets[k].push({ at, to: bx[k] });
                }
                prev = bx;
            });
            if (!first)
                continue;
            const params = cur.spring ?? springs.smooth;
            const value = (k) => targets[k].length
                ? springPath({ timestamp: t, from: first[k], targets: targets[k], spring: params })[0]
                : cur[k];
            const sx = cur.w > 0 ? value('w') / cur.w : 1, sy = cur.h > 0 ? value('h') / cur.h : 1;
            const dx = value('x') - cur.x, dy = value('y') - cur.y;
            if (Math.abs(dx) > 1e-3 || Math.abs(dy) > 1e-3 || Math.abs(sx - 1) > 1e-4 || Math.abs(sy - 1) > 1e-4)
                this.#layoutOffsets.set(cur.node, { dx, dy, sx, sy });
        }
    }
    // Painting
    async #paintTree(canvas, root, w, h, top = false) {
        const boxes = this.#layout(root, w, h);
        if (top)
            await this.#animateLayout(root, boxes);
        // Load video frames first so painting can run synchronously.
        const frames = new Map();
        const collect = async (n) => {
            if (n.type === 'video')
                frames.set(n, await this.#videoImage(n.media, n.sourceTime));
            for (const c of n.children)
                await collect(c);
        };
        await collect(root);
        // Offscreen content (shader children, masks) is rendered up front too.
        const offscreen = new Map();
        const pre = async (n) => {
            const b = boxes.get(n);
            if (n.type === 'shader') {
                for (const c of Object.values(n.shaderChildren)) {
                    if (c && typeof c === 'object' && 'type' in c)
                        offscreen.set(c, await this.#renderOffscreen(c, b.width, b.height));
                }
            }
            if (n.style.mask)
                offscreen.set(n.style.mask, await this.#renderOffscreen(n.style.mask, b.width, b.height));
            for (const c of n.children)
                await pre(c);
        };
        await pre(root);
        this.#paintNode(canvas, root, boxes, frames, offscreen);
    }
    async #renderOffscreen(node, w, h) {
        const W = Math.max(1, Math.ceil(w)), H = Math.max(1, Math.ceil(h));
        const s = this.#makeSurface(W, H);
        const c = s.canvas();
        c.clear(0);
        const root = { type: 'box', style: { size: { width: W, height: H } }, children: [node] };
        await this.#paintTree(c, root, W, H);
        const img = s.imageSnapshot();
        s.delete();
        return img;
    }
    #paintNode(canvas, n, boxes, frames, offscreen) {
        const b = boxes.get(n);
        if (!b || n.style.display === 'none')
            return;
        const st = n.style;
        const { width: w, height: h } = b;
        canvas.save();
        canvas.translate([b.x, b.y]);
        // Layout animation: draw the node where its spring is, not where layout put it this frame.
        const moved = this.#layoutOffsets.get(n);
        if (moved) {
            canvas.translate([moved.dx, moved.dy]);
            if (moved.sx !== 1 || moved.sy !== 1)
                canvas.scale([moved.sx, moved.sy]);
        }
        // Transforms apply after layout, so they don't move siblings.
        if (st.transform)
            this.#applyTransform(canvas, st.transform, st.transformOrigin, w, h);
        // Keep corners round while a layout animation scales the node.
        const radiusScale = moved && (moved.sx !== 1 || moved.sy !== 1) ? 2 / (moved.sx + moved.sy) : 1;
        const rr = this.#rrect(radiusScale === 1 || st.borderRadius === undefined
            ? st.borderRadius
            : typeof st.borderRadius === 'number'
                ? st.borderRadius * radiusScale
                : st.borderRadius.map((r) => r * radiusScale), w, h);
        const opacity = st.opacity ?? 1;
        // Glass: bend and frost what's behind, inside the shape.
        if (st.glass) {
            const radius = typeof st.borderRadius === 'number' ? st.borderRadius : (st.borderRadius?.[0] ?? 0);
            const { filter, temps } = buildGlass(st.glass === true ? {} : st.glass, b.width, b.height, radius);
            canvas.save();
            canvas.clipRRect(rr, undefined, true);
            canvas.saveLayer({ backdrop: filter });
            canvas.restore();
            canvas.restore();
            for (const t of temps)
                t.delete();
        }
        // Adjustment layer: grade or filter everything already drawn beneath, inside the shape.
        if (st.backdrop) {
            const bd = st.backdrop;
            const temps = [];
            let f = bd.blur ? imageFilters.blur([bd.blur / 2, bd.blur / 2], TileMode.Clamp) : null;
            if (f)
                temps.push(f);
            const cf = bd.grade ? resolveGrades(bd.grade) : null;
            if (cf) {
                f = imageFilters.colorFilter(cf, f);
                if (f)
                    temps.push(f);
            }
            if (bd.effects?.length) {
                const built = buildEffects(bd.effects, b.width, b.height, this.#frame, f);
                temps.push(...built.temps);
                f = built.filter;
            }
            if (f) {
                canvas.save();
                canvas.clipRRect(rr, undefined, true);
                canvas.saveLayer({ backdrop: f });
                canvas.restore();
                canvas.restore();
            }
            for (const t of temps)
                t.delete();
        }
        // Backdrop blur: blur what's behind, inside the shape.
        if (st.backdropBlur) {
            canvas.save();
            canvas.clipRRect(rr);
            const bd = imageFilters.blur([st.backdropBlur, st.backdropBlur], TileMode.Clamp);
            canvas.saveLayer({ backdrop: bd });
            canvas.restore();
            canvas.restore();
            bd?.delete();
        }
        // Group effects need a layer.
        let layer = false;
        const filters = [];
        const graded = st.grade ? resolveGrades(st.grade) : null;
        const fx = st.effects?.length ? st.effects : null;
        const styled = st.layerStyle ? buildLayerStyle(st.layerStyle, (g) => this.#gradient(g, w, h)) : null;
        if (styled)
            filters.push(...styled.temps);
        if (opacity < 1 ||
            st.blur ||
            st.filter ||
            st.colorFilter ||
            graded ||
            fx ||
            styled ||
            st.blendMode ||
            st.mask ||
            st.isolate) {
            layer = true;
            const p = new Paint();
            if (opacity < 1)
                p.setAlphaf(Math.max(0, opacity));
            let f = st.filter ?? null;
            if (st.blur) {
                const bl = imageFilters.blur([st.blur, st.blur], TileMode.Decal, f);
                filters.push(bl);
                f = bl;
            }
            if (styled?.filter)
                f = f ? (imageFilters.compose(f, styled.filter) ?? f) : styled.filter;
            if (fx) {
                const built = buildEffects(fx, b.width, b.height, this.#frame, f);
                filters.push(...built.temps);
                f = built.filter;
            }
            if (f)
                p.setImageFilter(f);
            const cf = graded && st.colorFilter
                ? (colorFilters.compose(graded, st.colorFilter) ?? graded)
                : (graded ?? st.colorFilter);
            if (cf)
                p.setColorFilter(cf);
            if (st.blendMode !== undefined)
                p.setBlendMode(typeof st.blendMode === 'string' ? (BLEND_MODE_NAMES[st.blendMode] ?? BlendMode.SrcOver) : st.blendMode);
            canvas.saveLayer({ paint: p });
            p.delete();
        }
        // Outer shadows
        const shadows = st.shadow ? (Array.isArray(st.shadow) ? st.shadow : [st.shadow]) : [];
        const outer = shadows.filter((s) => !s.inset);
        // As in CSS, outer shadows only show outside the box, so translucent boxes don't darken themselves.
        if (outer.length) {
            canvas.save();
            canvas.clipRRect(rr, ClipOp.Difference, true);
        }
        for (const sh of outer) {
            const p = this.#paint.reset().setAntiAlias(true).setColor(sh.color);
            const blur = sh.blur ?? 0;
            const mf = blur > 0 ? maskFilters.blur(BlurStyle.Normal, blur / 2) : null;
            p.setMaskFilter(mf);
            const spread = sh.spread ?? 0;
            const [ox, oy] = sh.offset ?? [0, 0];
            canvas.drawRRect(this.#rrect(st.borderRadius, w + spread * 2, h + spread * 2, ox - spread, oy - spread), p);
            p.setMaskFilter(null);
            mf?.delete();
        }
        if (outer.length)
            canvas.restore();
        // Background
        if (st.background !== undefined) {
            const p = this.#paint.reset().setAntiAlias(true).setDither(true);
            let tmp = null;
            if (st.background instanceof Shader)
                p.setShader(st.background);
            else if (typeof st.background === 'object' && st.background !== null && '__gradient' in st.background) {
                tmp = this.#gradient(st.background, w, h);
                p.setShader(tmp);
            }
            else
                p.setColor(st.background);
            canvas.drawRRect(rr, p);
            p.setShader(null);
            tmp?.delete();
        }
        // Inset shadows
        for (const sh of shadows.filter((s) => s.inset)) {
            canvas.save();
            canvas.clipRRect(rr);
            const p = this.#paint.reset().setAntiAlias(true).setColor(sh.color);
            const blur = sh.blur ?? 0;
            const mf = blur > 0 ? maskFilters.blur(BlurStyle.Normal, blur / 2) : null;
            p.setMaskFilter(mf);
            const spread = sh.spread ?? 0;
            const [ox, oy] = sh.offset ?? [0, 0];
            const inner = this.#rrect(st.borderRadius, w - spread * 2, h - spread * 2, ox + spread, oy + spread);
            const outer = RRect.newRect(Rect.fromXYWH(-w - blur * 3, -h - blur * 3, w * 3 + blur * 6, h * 3 + blur * 6));
            canvas.drawDRRect(outer, inner, p);
            p.setMaskFilter(null);
            mf?.delete();
            canvas.restore();
        }
        // Border
        const borderW = typeof st.border === 'number'
            ? st.border
            : Array.isArray(st.border)
                ? Number(st.border[0])
                : typeof st.border === 'object' && st.border
                    ? Number(st.border.left ?? 0)
                    : 0;
        if (borderW > 0 && st.borderColor !== undefined) {
            const p = this.#paint
                .reset()
                .setAntiAlias(true)
                .setStyle(PaintStyle.Stroke)
                .setStrokeWidth(borderW)
                .setColor(st.borderColor);
            canvas.drawRRect(this.#rrect(st.borderRadius, w - borderW, h - borderW, borderW / 2, borderW / 2), p);
        }
        // Clip children/content
        const ov = st.overflow;
        const clip = ov === 'hidden' || ov === 'clip' || (typeof ov === 'object' && ov && (ov.x === 'hidden' || ov.x === 'clip'));
        const contentClip = clip || st.borderRadius !== undefined;
        if (clip)
            canvas.clipRRect(rr);
        // Cached subtree
        if (st.cache) {
            const key = `${st.cache}:${w}x${h}`;
            let pic = this.#pictures.get(key);
            if (!pic) {
                const rec = new PictureRecorder();
                const rc = rec.beginRecording(Rect.fromWH(w, h));
                this.#paintContent(rc, n, b, boxes, frames, offscreen, contentClip ? rr : null);
                pic = rec.finishRecordingAsPicture();
                rec.delete();
                this.#pictures.set(key, pic);
            }
            canvas.drawPicture(pic);
        }
        else {
            this.#paintContent(canvas, n, b, boxes, frames, offscreen, contentClip ? rr : null);
        }
        // Mask
        if (st.mask) {
            const m = offscreen.get(st.mask);
            if (m) {
                const mode = st.maskMode ?? 'alpha';
                const p = new Paint().setBlendMode(mode.endsWith('inverted') ? BlendMode.DstOut : BlendMode.DstIn);
                // A luminance matte uses brightness as coverage.
                const luma = mode.startsWith('luminance') ? colorFilters.luma() : null;
                if (luma)
                    p.setColorFilter(luma);
                canvas.drawImage(m, [0, 0], p);
                p.delete();
                luma?.delete();
            }
        }
        if (layer)
            canvas.restore();
        for (const f of filters)
            f.delete();
        canvas.restore();
    }
    #paintContent(canvas, n, b, boxes, frames, offscreen, clipRR) {
        const { width: w, height: h } = b;
        const [il, it, ir, _ib] = b.inset;
        switch (n.type) {
            case 'path': {
                this.#drawPath(canvas, n, w, h);
                break;
            }
            case 'text': {
                const p = this.#paragraphFor(n);
                p.layout(Math.max(0, w - il - ir));
                if (n.text.warp && n.text.warp.bend !== 0)
                    this.#paintWarped(canvas, p, n, il, it);
                else if (n.text.split)
                    this.#paintSplit(canvas, p, n, il, it);
                else if (this.comp.textRendering === 'native' || !p.paintOutlines(canvas, [il, it]))
                    p.paint(canvas, [il, it]);
                break;
            }
            case 'image': {
                const img = n.source instanceof ImageAsset ? n.source._frameAt(n.localTime) : n.source;
                if (img)
                    this.#drawMedia(canvas, img, w, h, n.fit, n.objectPosition, clipRR, n.sampling);
                break;
            }
            case 'video': {
                const img = frames.get(n);
                if (img)
                    this.#drawMedia(canvas, img, w, h, n.fit, undefined, clipRR);
                break;
            }
            case 'svg': {
                const dom = n.asset._domWith(n.attributes);
                if (dom) {
                    const s = dom.intrinsicSize();
                    const iw = s.width || s.viewBox?.[2] || w, ih = s.height || s.viewBox?.[3] || h;
                    const sc = n.fit === 'fill'
                        ? [w / iw, h / ih]
                        : n.fit === 'cover'
                            ? [Math.max(w / iw, h / ih)]
                            : n.fit === 'none'
                                ? [1]
                                : [Math.min(w / iw, h / ih)];
                    const sx = sc[0], sy = sc[1] ?? sc[0];
                    canvas.save();
                    if (clipRR)
                        canvas.clipRRect(clipRR);
                    canvas.translate([(w - iw * sx) / 2, (h - ih * sy) / 2]);
                    canvas.scale([sx, sy]);
                    dom.setContainerSize([iw, ih]);
                    dom.render(canvas);
                    canvas.restore();
                }
                break;
            }
            case 'shader': {
                const program = n.transition ? transitionProgram(n.transition) : null;
                const effect = program
                    ? this.#effect(program.sksl)
                    : typeof n.effect === 'string'
                        ? this.#effect(n.effect)
                        : n.effect;
                const kids = {};
                const temps = [];
                for (const [name, c] of Object.entries(n.shaderChildren)) {
                    if (c instanceof Shader)
                        kids[name] = c;
                    else if (c instanceof ImageAsset) {
                        const img = c._loaded()?.image;
                        if (img) {
                            const sh = img.makeShader(TileMode.Clamp, TileMode.Clamp, 'linear', Matrix.scale(w / img.width(), h / img.height()));
                            temps.push(sh);
                            kids[name] = sh;
                        }
                    }
                    else {
                        const img = offscreen.get(c);
                        if (img) {
                            const sh = img.makeShader(TileMode.Clamp, TileMode.Clamp, 'linear');
                            temps.push(sh);
                            kids[name] = sh;
                        }
                    }
                }
                for (const name of program?.textures ?? [])
                    if (!kids[name])
                        throw new Error(`Transition '${n.transition}' needs a texture '${name}': pass it with textures: { ${name}: imageAsset }`);
                const uniforms = program
                    ? { ...program.defaults, ...n.uniforms, _resolution: [w, h], ratio: w / Math.max(1, h) }
                    : { iResolution: [w, h], ...n.uniforms };
                const sh = effect.makeShader(uniforms, kids);
                const p = this.#paint.reset().setShader(sh);
                if (clipRR)
                    canvas.drawRRect(clipRR, p);
                else
                    canvas.drawRect(Rect.fromWH(w, h), p);
                p.setShader(null);
                sh.delete();
                for (const t of temps)
                    t.delete();
                break;
            }
            case 'draw': {
                canvas.save();
                canvas.clipRect(Rect.fromWH(w, h));
                n.fn(canvas, { width: w, height: h }, n.ctx);
                canvas.restore();
                break;
            }
            case 'lottie':
                break;
        }
        const kids = [...n.children].sort((a, c) => (a.style.zIndex ?? 0) - (c.style.zIndex ?? 0));
        for (const c of kids)
            this.#paintNode(canvas, c, boxes, frames, offscreen);
    }
    #drawMedia(canvas, img, w, h, fit, pos, clipRR, sampling) {
        canvas.save();
        if (clipRR)
            canvas.clipRRect(clipRR);
        const px = pos ? pct(pos[0], 1, 0.5) : 0.5, py = pos ? pct(pos[1], 1, 0.5) : 0.5;
        drawFit(canvas, img, Rect.fromWH(w, h), fit, [px, py], null, sampling ?? 'linear');
        canvas.restore();
    }
    #effect(sksl) {
        let e = this.#effects.get(sksl);
        if (!e) {
            e = RuntimeEffect.makeForShader(sksl);
            this.#effects.set(sksl, e);
        }
        return e;
    }
    #rrect(radius, w, h, x = 0, y = 0) {
        const r = Rect.fromXYWH(x, y, w, h);
        if (radius === undefined)
            return RRect.newRect(r);
        const max = Math.min(w, h) / 2;
        const v = typeof radius === 'number' ? [radius, radius, radius, radius] : radius;
        return RRect.fromRadii(r, v.map((x) => Math.max(0, Math.min(max, x))));
    }
    /** Frame number being drawn, for effects that change every frame (grain). */
    #frame = 0;
    #paintWarped(canvas, p, n, x, y) {
        const outline = new Path();
        const lines = p.getLineMetrics();
        for (let i = 0; i < lines.length; i++) {
            const lp = p.getPath(i);
            outline.addPath(lp);
            lp.delete();
        }
        const width = Math.max(1, p.longestLine()), height = Math.max(1, p.height());
        const warped = outline.warp(n.text.warp.style, n.text.warp.bend, [0, 0, width, height], 0.75);
        const paint = this.#paint.reset().setAntiAlias(true);
        const color = n.text.color;
        if (color instanceof Shader)
            paint.setShader(color);
        else
            paint.setColor(color ?? '#000000');
        canvas.save();
        canvas.translate([x, y]);
        canvas.drawPath(warped, paint);
        canvas.restore();
        paint.setShader(null);
        outline.delete();
        warped.delete();
    }
    #splitStyles = new Float32Array(0);
    #splitColors = new Uint32Array(0);
    #paintSplit(canvas, p, n, x, y) {
        const split = n.text.split;
        const text = n.content.map((c) => (typeof c === 'string' ? c : c.text)).join('');
        let starts, texts;
        if (split.by === 'lines') {
            const lines = p.getLineMetrics();
            starts = Uint32Array.from(lines.map((l) => l.startIndex));
            texts = lines.map((l) => text.slice(l.startIndex, l.endIndex));
        }
        else
            ({ starts, texts } = segmentUnits(text, split.by, n.text.locale));
        const count = starts.length;
        if (this.#splitStyles.length < count * 5) {
            this.#splitStyles = new Float32Array(count * 5);
            this.#splitColors = new Uint32Array(count);
        }
        const styles = this.#splitStyles, colors = this.#splitColors;
        const base = n.text.color === undefined || n.text.color instanceof Shader ? undefined : n.text.color;
        for (let i = 0; i < count; i++) {
            const st = split.style({ index: i, count, text: texts[i], color: base });
            styles[i * 5] = st.opacity ?? 1;
            styles[i * 5 + 1] = st.x ?? 0;
            styles[i * 5 + 2] = st.y ?? 0;
            styles[i * 5 + 3] = st.scale ?? 1;
            styles[i * 5 + 4] = st.rotate ?? 0;
            colors[i] = st.color === undefined ? 0 : toColorInt(st.color) >>> 0;
        }
        p.paintSplit(canvas, [x, y], starts, styles.subarray(0, count * 5), colors.subarray(0, count));
    }
    #drawPath(canvas, n, w, h) {
        const trim = n.trim;
        const trimmed = trim && (trim.start !== undefined || trim.end !== undefined || trim.offset !== undefined)
            ? n.path.trim(trim.start ?? 0, trim.end ?? 1, trim.offset ?? 0)
            : null;
        const shape = trimmed ?? n.path;
        const paintWith = (source, style) => {
            const p = this.#paint.reset().setAntiAlias(true).setStyle(style);
            let tmp = null;
            if (typeof source === 'object' && source !== null && '__gradient' in source) {
                tmp = this.#gradient(source, w, h);
                p.setShader(tmp);
            }
            else
                p.setColor(source);
            return { p, tmp };
        };
        const fill = n.fill === undefined ? (n.stroke === undefined ? '#000000' : null) : n.fill;
        if (fill !== null) {
            const { p, tmp } = paintWith(fill, PaintStyle.Fill);
            canvas.drawPath(shape, p);
            p.setShader(null);
            tmp?.delete();
        }
        if (n.stroke !== undefined) {
            const sw = n.strokeWidth ?? 1;
            const { p, tmp } = paintWith(n.stroke, PaintStyle.Stroke);
            p.setStrokeWidth(sw);
            p.setStrokeCap({ butt: StrokeCap.Butt, round: StrokeCap.Round, square: StrokeCap.Square }[n.strokeCap ?? 'butt']);
            p.setStrokeJoin({ miter: StrokeJoin.Miter, round: StrokeJoin.Round, bevel: StrokeJoin.Bevel }[n.strokeJoin ?? 'miter']);
            const dash = n.dash && n.dash.length > 0 ? pathEffects.dash(n.dash.length % 2 ? [...n.dash, ...n.dash] : n.dash) : null;
            p.setPathEffect(dash);
            canvas.drawPath(shape, p);
            p.setPathEffect(null);
            dash?.delete();
            // Arrowheads point along the path at its (trimmed) ends.
            for (const end of ['start', 'end']) {
                const a = n.arrow?.[end];
                if (!a)
                    continue;
                const v = shape.posTanAt(end === 'end' ? 1 : 0);
                if (!v)
                    continue;
                const size = typeof a === 'number' ? a : sw * 4;
                const dir = end === 'end' ? 1 : -1;
                const [x, y] = [v[0], v[1]];
                const len = Math.hypot(v[2], v[3]) || 1;
                const [tx, ty] = [(v[2] / len) * dir, (v[3] / len) * dir];
                const head = new Path()
                    .moveTo([x + tx * size * 0.5, y + ty * size * 0.5])
                    .lineTo([x - tx * size * 0.5 - ty * size * 0.5, y - ty * size * 0.5 + tx * size * 0.5])
                    .lineTo([x - tx * size * 0.5 + ty * size * 0.5, y - ty * size * 0.5 - tx * size * 0.5])
                    .close();
                p.setStyle(PaintStyle.Fill);
                canvas.drawPath(head, p);
                p.setStyle(PaintStyle.Stroke);
                head.delete();
            }
            p.setShader(null);
            tmp?.delete();
        }
        trimmed?.delete();
    }
    #gradient(g, w, h) {
        // A stop is a color, or [color, position]. (A 4-number array is an RGBA color.)
        const stops = g.stops.map((s) => (Array.isArray(s) && s.length === 2 ? s : [s, undefined]));
        const colors = stops.map((s) => s[0]);
        let positions = null;
        if (stops.some((s) => s[1] !== undefined)) {
            positions = stops.map((s, i) => s[1] ?? i / Math.max(1, stops.length - 1));
        }
        if (g.__gradient === 'linear') {
            const a = ((g.angle ?? 180) * Math.PI) / 180;
            const dx = Math.sin(a), dy = -Math.cos(a);
            const half = (Math.abs(w * dx) + Math.abs(h * dy)) / 2;
            const cx = w / 2, cy = h / 2;
            return Shader.linearGradient([
                [cx - dx * half, cy - dy * half],
                [cx + dx * half, cy + dy * half],
            ], colors, positions, TileMode.Clamp);
        }
        const cx = pct(g.center?.[0], w, w / 2), cy = pct(g.center?.[1], h, h / 2);
        const far = Math.max(Math.hypot(cx, cy), Math.hypot(w - cx, cy), Math.hypot(cx, h - cy), Math.hypot(w - cx, h - cy));
        const r = g.radius === undefined ? far : pct(g.radius, Math.max(w, h), far);
        return Shader.radialGradient([cx, cy], r, colors, positions, TileMode.Clamp);
    }
    #applyTransform(canvas, tf, origin, w, h) {
        const ox = pct(origin?.[0], w, w / 2), oy = pct(origin?.[1], h, h / 2);
        canvas.translate([ox, oy]);
        for (const t of (Array.isArray(tf) ? tf : [tf])) {
            if (t.translate)
                canvas.translate([t.translate[0], t.translate[1]]);
            if (t.translateX || t.translateY)
                canvas.translate([t.translateX ?? 0, t.translateY ?? 0]);
            if (t.perspective || t.rotateX || t.rotateY) {
                let m = M44.identity();
                if (t.perspective)
                    m = M44.cssPerspective(t.perspective);
                if (t.rotateX)
                    m = m.concat(M44.rotate([1, 0, 0], (t.rotateX * Math.PI) / 180));
                if (t.rotateY)
                    m = m.concat(M44.rotate([0, 1, 0], (t.rotateY * Math.PI) / 180));
                canvas.concat44(m);
            }
            if (t.matrix)
                canvas.concat44(new M44(t.matrix));
            if (t.rotate)
                canvas.rotate(t.rotate);
            if (t.scale !== undefined)
                canvas.scale(typeof t.scale === 'number' ? [t.scale, t.scale] : [t.scale[0], t.scale[1]]);
            if (t.skew)
                canvas.skew([Math.tan((t.skew[0] * Math.PI) / 180), Math.tan((t.skew[1] * Math.PI) / 180)]);
        }
        canvas.translate([-ox, -oy]);
    }
    async dispose() {
        for (const v of this.#videos.values())
            await v.dispose();
        this.#videos.clear();
        this.#paragraphs.clear();
        this.#pictures.clear();
        for (const e of this.#effects.values())
            e.delete();
        this.#effects.clear();
        this.#tree.delete();
        this.#paint.delete();
        for (const d of this.#deferred.values())
            d.free?.(d.layout);
        this.#deferred.clear();
        this.#accum?.delete();
        this.#accum = null;
        this.lastBitmap?.close();
        this.lastBitmap = null;
        if (this.#ring.length) {
            for (const s of this.#ring)
                s.delete();
        }
        else {
            this.surface?.delete();
        }
        this.#ring = [];
        this.surface = null;
        this.context?.delete();
        this.context = null;
    }
}
function colorSpaceCode(cs) {
    switch (cs) {
        case 'display-p3':
            return ColorSpace.DisplayP3;
        case 'rec2020-pq':
            return ColorSpace.Rec2020PQ;
        case 'rec2020-hlg':
            return ColorSpace.Rec2020HLG;
        default:
            return ColorSpace.SRGB;
    }
}
export { FontAsset, LottieAsset, SvgAsset, toColor4f, toColorInt };
//# sourceMappingURL=renderer.js.map