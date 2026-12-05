var __addDisposableResource = (this && this.__addDisposableResource) || function (env, value, async) {
    if (value !== null && value !== void 0) {
        if (typeof value !== "object" && typeof value !== "function") throw new TypeError("Object expected.");
        var dispose, inner;
        if (async) {
            if (!Symbol.asyncDispose) throw new TypeError("Symbol.asyncDispose is not defined.");
            dispose = value[Symbol.asyncDispose];
        }
        if (dispose === void 0) {
            if (!Symbol.dispose) throw new TypeError("Symbol.dispose is not defined.");
            dispose = value[Symbol.dispose];
            if (async) inner = dispose;
        }
        if (typeof dispose !== "function") throw new TypeError("Object not disposable.");
        if (inner) dispose = function() { try { inner.call(this); } catch (e) { return Promise.reject(e); } };
        env.stack.push({ value: value, dispose: dispose, async: async });
    }
    else if (async) {
        env.stack.push({ async: true });
    }
    return value;
};
var __disposeResources = (this && this.__disposeResources) || (function (SuppressedError) {
    return function (env) {
        function fail(e) {
            env.error = env.hasError ? new SuppressedError(e, env.error, "An error was suppressed during disposal.") : e;
            env.hasError = true;
        }
        var r, s = 0;
        function next() {
            while (r = env.stack.pop()) {
                try {
                    if (!r.async && s === 1) return s = 0, env.stack.push(r), Promise.resolve().then(next);
                    if (r.dispose) {
                        var result = r.dispose.call(r.value);
                        if (r.async) return s |= 2, Promise.resolve(result).then(next, function(e) { fail(e); return next(); });
                    }
                    else s |= 1;
                }
                catch (e) {
                    fail(e);
                }
            }
            if (s === 1) return env.hasError ? Promise.reject(env.error) : Promise.resolve();
            if (env.hasError) throw env.error;
        }
        return next();
    };
})(typeof SuppressedError === "function" ? SuppressedError : function (error, suppressed, message) {
    var e = new Error(message);
    return e.name = "SuppressedError", e.error = error, e.suppressed = suppressed, e;
});
import { importNode } from "../native/node-import.js";
import { N } from "../native/runtime.js";
import { colors4fArray, toColor4f, toColorInt } from "./color.js";
import { AlphaType, BLEND_MODE_NAMES, BlendMode, ClipOp, ColorSpace, ColorType, EncodedImageFormat, TileMode, } from "./enums.js";
import { SkiaError } from "./errors.js";
import { M44, Matrix, matrixArray, Rect, RRect, rectArray, toRect, } from "./geometry.js";
import { EMPTY_F32, EMPTY_U32, h, SkObject } from "./object.js";
// Value types
/** Pixel format of a surface or image. */
export class ImageInfo {
    width;
    height;
    colorType;
    alphaType;
    colorSpace;
    constructor(width, height, colorType = ColorType.N32, alphaType = AlphaType.Premul, colorSpace = ColorSpace.SRGB) {
        this.width = width;
        this.height = height;
        this.colorType = colorType;
        this.alphaType = alphaType;
        this.colorSpace = colorSpace;
    }
    static newN32Premul([w, h], colorSpace = ColorSpace.SRGB) {
        return new ImageInfo(w, h, ColorType.N32, AlphaType.Premul, colorSpace);
    }
    static new([w, h], colorType, alphaType, colorSpace = ColorSpace.SRGB) {
        return new ImageInfo(w, h, colorType, alphaType, colorSpace);
    }
    bytesPerPixel() {
        switch (this.colorType) {
            case ColorType.Alpha_8:
            case ColorType.Gray_8:
                return 1;
            case ColorType.RGB_565:
                return 2;
            case ColorType.RGBA_F16:
                return 8;
            case ColorType.RGBA_F32:
                return 16;
            default:
                return 4;
        }
    }
    minRowBytes() {
        return this.width * this.bytesPerPixel();
    }
}
/** How images are sampled when scaled. */
export class SamplingOptions {
    code;
    constructor(code) {
        this.code = code;
    }
    static nearest() {
        return new SamplingOptions(0);
    }
    static linear() {
        return new SamplingOptions(1);
    }
    static mipmap() {
        return new SamplingOptions(2);
    }
    /** Cubic resampling: `CubicResampler.mitchell()` or `CubicResampler.catmullRom()`. */
    static cubic(r = CubicResampler.mitchell()) {
        return new SamplingOptions(r.code);
    }
}
export class CubicResampler {
    code;
    constructor(code) {
        this.code = code;
    }
    static mitchell() {
        return new CubicResampler(3);
    }
    static catmullRom() {
        return new CubicResampler(4);
    }
}
export function samplingCode(s) {
    if (s === undefined)
        return 1;
    if (s instanceof SamplingOptions)
        return s.code;
    return { nearest: 0, linear: 1, mipmap: 2, cubic: 3 }[s];
}
function blendCode(m) {
    if (typeof m === 'number')
        return m;
    const v = BLEND_MODE_NAMES[m];
    if (v === undefined)
        throw new TypeError(`Unknown blend mode '${m}'`);
    return v;
}
function f32(v) {
    return v instanceof Float32Array ? v : new Float32Array(v);
}
function flatPoints(pts) {
    const out = new Float32Array(pts.length * 2);
    pts.forEach((p, i) => {
        out[i * 2] = p[0];
        out[i * 2 + 1] = p[1];
    });
    return out;
}
function _rrectArray(r) {
    return r instanceof RRect ? r.toArray() : RRect.newRect(r).toArray();
}
// Surface
/** Pixels in CPU memory (raster) or on the GPU, with a canvas to draw into them. */
export class Surface extends SkObject {
    #canvas = null;
    /** @internal wraps an existing handle */
    static _wrap(handle) {
        return new Surface(handle);
    }
    /** The canvas drawing into this surface. Always the same object. */
    canvas() {
        this.#canvas ??= new Canvas(N().surface_canvas(this.handle));
        return this.#canvas;
    }
    width() {
        return N().surface_width(this.handle);
    }
    height() {
        return N().surface_height(this.handle);
    }
    imageInfo() {
        const [ct, at] = N().surface_image_info(this.handle);
        return new ImageInfo(this.width(), this.height(), ct, at);
    }
    isGpu() {
        return N().surface_is_gpu(this.handle);
    }
    /** True when a hardware encoder can read this surface without copying. */
    isEncoderCompatible() {
        return N().surface_iosurface(this.handle) !== 0;
    }
    /** Flushes GPU work and waits for it to finish. */
    flushSync() {
        N().surface_flush_sync(this.handle);
    }
    /** Immutable snapshot of the current contents. */
    imageSnapshot() {
        return new Image(N().surface_image_snapshot(this.handle));
    }
    /** Reads pixels (default: the whole surface as RGBA8888 unpremultiplied). */
    readPixels(x = 0, y = 0, info) {
        const i = info ?? new ImageInfo(this.width(), this.height(), ColorType.RGBA_8888, AlphaType.Unpremul);
        return N().surface_read_pixels(this.handle, x, y, i.width, i.height, i.colorType, i.alphaType);
    }
    /** Reads pixels without blocking other JavaScript while GPU work finishes. */
    async readPixelsAsync(info) {
        this.flushAndSubmit();
        return this.readPixels(0, 0, info);
    }
    writePixels(pixels, info, x = 0, y = 0) {
        N().surface_write_pixels(this.handle, x, y, info.width, info.height, info.colorType, info.alphaType, pixels);
    }
    /** Encodes the current contents. */
    encodeToData(format = EncodedImageFormat.PNG, quality = 100) {
        return N().surface_encode(this.handle, format, quality);
    }
    flushAndSubmit() {
        N().surface_flush_and_submit(this.handle);
    }
    delete() {
        this.#canvas = null;
        super.delete();
    }
}
/** CPU raster surfaces. For GPU surfaces see `gpu.surfaces`. */
export const surfaces = {
    raster(info) {
        try {
            return new Surface(N().surface_raster(info.width, info.height, info.colorType, info.alphaType, info.colorSpace));
        }
        catch {
            return null;
        }
    },
    rasterN32Premul([w, h]) {
        try {
            return new Surface(N().surface_raster_n32_premul(w, h));
        }
        catch {
            return null;
        }
    },
    null([w, h]) {
        try {
            return new Surface(N().surface_null(w, h));
        }
        catch {
            return null;
        }
    },
};
/** Draws into a surface, picture recorder or PDF page. Owned by its target; never delete it yourself. */
export class Canvas {
    handle;
    constructor(handle) {
        this.handle = handle;
    }
    save() {
        return N().canvas_save(this.handle);
    }
    saveLayer(rec = {}) {
        return N().canvas_save_layer(this.handle, rectArray(rec.bounds), h(rec.paint), h(rec.backdrop));
    }
    saveLayerAlpha(bounds, alpha) {
        return N().canvas_save_layer_alpha(this.handle, rectArray(bounds), Math.max(0, Math.min(255, Math.round(alpha))));
    }
    restore() {
        N().canvas_restore(this.handle);
    }
    restoreToCount(count) {
        N().canvas_restore_to_count(this.handle, count);
    }
    saveCount() {
        return N().canvas_save_count(this.handle);
    }
    translate([dx, dy]) {
        N().canvas_translate(this.handle, dx, dy);
    }
    scale([sx, sy]) {
        N().canvas_scale(this.handle, sx, sy);
    }
    rotate(degrees, pivot = [0, 0]) {
        N().canvas_rotate(this.handle, degrees, pivot[0], pivot[1]);
    }
    skew([kx, ky]) {
        N().canvas_skew(this.handle, kx, ky);
    }
    concat(m) {
        N().canvas_concat(this.handle, matrixArray(m));
    }
    concat44(m) {
        N().canvas_concat44(this.handle, m instanceof M44 ? m.m : f32(m));
    }
    setMatrix(m) {
        N().canvas_set_matrix(this.handle, m instanceof M44 ? m.m : f32(m));
    }
    resetMatrix() {
        N().canvas_reset_matrix(this.handle);
    }
    localToDevice() {
        return new M44(N().canvas_local_to_device(this.handle));
    }
    deviceClipBounds() {
        const [l, t, r, b] = N().canvas_device_clip_bounds(this.handle);
        return new Rect(l, t, r, b);
    }
    baseLayerSize() {
        const [w, hh] = N().canvas_size(this.handle);
        return [w, hh];
    }
    clipRect(rect, op = ClipOp.Intersect, antiAlias = false) {
        const r = toRect(rect);
        N().canvas_clip_rect(this.handle, r.left, r.top, r.right, r.bottom, op, antiAlias);
    }
    clipRRect(rrect, op = ClipOp.Intersect, antiAlias = true) {
        N().canvas_clip_rrect(this.handle, rrect.toArray(), op, antiAlias);
    }
    clipPath(path, op = ClipOp.Intersect, antiAlias = true) {
        N().canvas_clip_path(this.handle, path.handle, op, antiAlias);
    }
    clipShader(shader, op = ClipOp.Intersect) {
        N().canvas_clip_shader(this.handle, shader.handle, op);
    }
    clear(color = 0) {
        N().canvas_clear(this.handle, new Float32Array(toColor4f(color)));
    }
    drawColor(color, mode = BlendMode.SrcOver) {
        N().canvas_draw_color(this.handle, new Float32Array(toColor4f(color)), blendCode(mode));
    }
    drawPaint(paint) {
        N().canvas_draw_paint(this.handle, paint.handle);
    }
    drawRect(rect, paint) {
        const r = toRect(rect);
        N().canvas_draw_rect(this.handle, r.left, r.top, r.right, r.bottom, paint.handle);
    }
    drawRRect(rrect, paint) {
        N().canvas_draw_rrect(this.handle, rrect.toArray(), paint.handle);
    }
    drawDRRect(outer, inner, paint) {
        N().canvas_draw_drrect(this.handle, outer.toArray(), inner.toArray(), paint.handle);
    }
    drawCircle([cx, cy], radius, paint) {
        N().canvas_draw_circle(this.handle, cx, cy, radius, paint.handle);
    }
    drawOval(rect, paint) {
        const r = toRect(rect);
        N().canvas_draw_oval(this.handle, r.left, r.top, r.right, r.bottom, paint.handle);
    }
    drawArc(oval, startAngle, sweepAngle, useCenter, paint) {
        const r = toRect(oval);
        N().canvas_draw_arc(this.handle, r.left, r.top, r.right, r.bottom, startAngle, sweepAngle, useCenter, paint.handle);
    }
    drawLine([x0, y0], [x1, y1], paint) {
        N().canvas_draw_line(this.handle, x0, y0, x1, y1, paint.handle);
    }
    drawPoints(mode, points, paint) {
        N().canvas_draw_points(this.handle, mode, flatPoints(points), paint.handle);
    }
    drawPath(path, paint) {
        N().canvas_draw_path(this.handle, path.handle, paint.handle);
    }
    drawImage(image, [x, y], paint) {
        N().canvas_draw_image(this.handle, image.handle, x, y, 1, h(paint));
    }
    drawImageWithSamplingOptions(image, [x, y], sampling, paint) {
        N().canvas_draw_image(this.handle, image.handle, x, y, samplingCode(sampling), h(paint));
    }
    drawImageRect(image, src, dst, paint, strict = false) {
        N().canvas_draw_image_rect(this.handle, image.handle, rectArray(src), rectArray(dst), 1, h(paint), strict);
    }
    drawImageRectWithSamplingOptions(image, src, dst, sampling, paint, strict = false) {
        N().canvas_draw_image_rect(this.handle, image.handle, rectArray(src), rectArray(dst), samplingCode(sampling), h(paint), strict);
    }
    drawImageNine(image, center, dst, filterLinear = true, paint) {
        N().canvas_draw_image_nine(this.handle, image.handle, rectArray(center), rectArray(dst), filterLinear, h(paint));
    }
    drawStr(text, [x, y], font, paint) {
        N().canvas_draw_str(this.handle, text, x, y, font.handle, paint.handle);
    }
    drawTextBlob(blob, [x, y], paint) {
        N().canvas_draw_text_blob(this.handle, blob.handle, x, y, paint.handle);
    }
    drawGlyphsAt(glyphs, positions, [ox, oy], font, paint) {
        N().canvas_draw_glyphs_at(this.handle, new Uint32Array(glyphs), flatPoints(positions), ox, oy, font.handle, paint.handle);
    }
    drawPicture(picture, matrix, paint) {
        N().canvas_draw_picture(this.handle, picture.handle, matrixArray(matrix), h(paint));
    }
    /** Draws sprites from `atlas`. `xforms` are [scos, ssin, tx, ty] per sprite. */
    drawAtlas(atlas, xforms, tex, colors, mode, sampling = 'linear', paint) {
        N().canvas_draw_atlas(this.handle, atlas.handle, new Float32Array(xforms.flat()), new Float32Array(tex.flatMap((r) => toRect(r).toArray())), colors ? new Uint32Array(colors.map(toColorInt)) : EMPTY_U32, blendCode(mode), samplingCode(sampling), h(paint));
    }
    drawVertices(mode, positions, texCoords, colors, indices, blend, paint) {
        N().canvas_draw_vertices(this.handle, mode, flatPoints(positions), texCoords ? flatPoints(texCoords) : EMPTY_F32, colors ? new Uint32Array(colors.map(toColorInt)) : EMPTY_U32, indices ? new Uint32Array(indices) : EMPTY_U32, blendCode(blend), paint.handle);
    }
    /** Draws a laid-out paragraph (same as `paragraph.paint(canvas, origin)`). */
    drawParagraph(paragraph, origin) {
        paragraph.paint(this, origin);
    }
}
// Paint
/** How to draw: color or shader, style, stroke, filters and blending. Setters return `this`. */
export class Paint extends SkObject {
    /** @param _handle internal: adopt an existing native paint */
    constructor(color, _handle) {
        super(_handle ?? N().paint_new());
        if (color !== undefined)
            this.setColor(color);
    }
    copy() {
        return new Paint(undefined, N().paint_copy(this.handle));
    }
    reset() {
        N().paint_reset(this.handle);
        return this;
    }
    setColor(color) {
        if (typeof color === 'number' || typeof color === 'string')
            N().paint_set_color(this.handle, toColorInt(color));
        else {
            const [r, g, b, a] = toColor4f(color);
            N().paint_set_color4f(this.handle, r, g, b, a, ColorSpace.SRGB);
        }
        return this;
    }
    setColor4f(color, colorSpace = ColorSpace.SRGB) {
        const [r, g, b, a] = toColor4f(color);
        N().paint_set_color4f(this.handle, r, g, b, a, colorSpace);
        return this;
    }
    getColor4f() {
        const c = N().paint_get_color4f(this.handle);
        return [c[0], c[1], c[2], c[3]];
    }
    setAlphaf(a) {
        N().paint_set_alphaf(this.handle, a);
        return this;
    }
    getAlphaf() {
        return N().paint_get_alphaf(this.handle);
    }
    setAntiAlias(aa) {
        N().paint_set_anti_alias(this.handle, aa);
        return this;
    }
    setDither(d) {
        N().paint_set_dither(this.handle, d);
        return this;
    }
    setStyle(style) {
        N().paint_set_style(this.handle, style);
        return this;
    }
    setStrokeWidth(w) {
        N().paint_set_stroke_width(this.handle, w);
        return this;
    }
    getStrokeWidth() {
        return N().paint_get_stroke_width(this.handle);
    }
    setStrokeCap(cap) {
        N().paint_set_stroke_cap(this.handle, cap);
        return this;
    }
    setStrokeJoin(join) {
        N().paint_set_stroke_join(this.handle, join);
        return this;
    }
    setStrokeMiter(limit) {
        N().paint_set_stroke_miter(this.handle, limit);
        return this;
    }
    setShader(shader) {
        N().paint_set_shader(this.handle, h(shader));
        return this;
    }
    setColorFilter(f) {
        N().paint_set_color_filter(this.handle, h(f));
        return this;
    }
    setImageFilter(f) {
        N().paint_set_image_filter(this.handle, h(f));
        return this;
    }
    setMaskFilter(f) {
        N().paint_set_mask_filter(this.handle, h(f));
        return this;
    }
    setPathEffect(e) {
        N().paint_set_path_effect(this.handle, h(e));
        return this;
    }
    setBlendMode(mode) {
        N().paint_set_blend_mode(this.handle, blendCode(mode));
        return this;
    }
    setBlender(b) {
        N().paint_set_blender(this.handle, h(b));
        return this;
    }
    /** The outline this paint would fill for `path` (e.g. a stroke turned into a fillable path). */
    getFillPath(path, resScale = 1) {
        return Path._wrap(N().paint_get_fill_path(this.handle, path.handle, resScale));
    }
}
// Path
/** A mutable path. Methods that build return `this`; methods that derive return new paths. */
export class Path extends SkObject {
    constructor(handle) {
        super(handle ?? N().path_new());
    }
    /** @internal */
    static _wrap(handle) {
        return new Path(handle);
    }
    static fromSVG(d) {
        try {
            return new Path(N().path_from_svg(d));
        }
        catch {
            return null;
        }
    }
    /** Interpolates: `weight` 1 gives `a`, 0 gives `b`. Null if the paths aren't compatible. */
    static interpolate(a, b, weight) {
        if (!N().path_is_interpolatable(a.handle, b.handle))
            return null;
        return new Path(N().path_interpolate(a.handle, b.handle, weight));
    }
    static op(a, b, op) {
        try {
            return new Path(N().path_op(a.handle, b.handle, op));
        }
        catch {
            return null;
        }
    }
    copy() {
        return new Path(N().path_copy(this.handle));
    }
    toSVGString() {
        return N().path_to_svg(this.handle);
    }
    /**
     * The part between `start` and `end`, as fractions of the total length of all contours. `offset` shifts both
     * and wraps around, so a fixed-length piece can travel along the path.
     */
    trim(start, end, offset = 0) {
        return Path._wrap(N().path_trim(this.handle, start, end, offset));
    }
    /** `[x, y, tangentX, tangentY]` at `fraction` of the total length, or null for an empty path. */
    posTanAt(fraction) {
        const v = N().path_pos_tan_at(this.handle, fraction);
        return v.length ? [v[0], v[1], v[2], v[3]] : null;
    }
    /** Total length of all contours. */
    totalLength() {
        return N().path_total_length(this.handle);
    }
    /**
     * Bends the path inside `bounds`, as text warps do. `bend` is -1..1. Curves are resampled every `step` units.
     */
    warp(style, bend, [l, t, r, b], step = 1) {
        const mode = { arc: 0, arch: 1, bulge: 2, flag: 3, wave: 4, rise: 5 }[style];
        return Path._wrap(N().path_warp(this.handle, mode, bend, l, t, r, b, step));
    }
    reset() {
        N().path_reset(this.handle);
        return this;
    }
    moveTo([x, y]) {
        N().path_move_to(this.handle, x, y);
        return this;
    }
    lineTo([x, y]) {
        N().path_line_to(this.handle, x, y);
        return this;
    }
    quadTo([x1, y1], [x2, y2]) {
        N().path_quad_to(this.handle, x1, y1, x2, y2);
        return this;
    }
    conicTo([x1, y1], [x2, y2], w) {
        N().path_conic_to(this.handle, x1, y1, x2, y2, w);
        return this;
    }
    cubicTo([x1, y1], [x2, y2], [x3, y3]) {
        N().path_cubic_to(this.handle, x1, y1, x2, y2, x3, y3);
        return this;
    }
    rMoveTo([dx, dy]) {
        N().path_r_move_to(this.handle, dx, dy);
        return this;
    }
    rLineTo([dx, dy]) {
        N().path_r_line_to(this.handle, dx, dy);
        return this;
    }
    /** Arc inside `oval` from `startAngle` sweeping `sweepAngle` degrees. */
    arcToOval(oval, startAngle, sweepAngle, forceMoveTo = false) {
        const r = toRect(oval);
        N().path_arc_to_oval(this.handle, r.left, r.top, r.right, r.bottom, startAngle, sweepAngle, forceMoveTo);
        return this;
    }
    /** Canvas2D-style tangent arc. */
    arcToTangent([x1, y1], [x2, y2], radius) {
        N().path_arc_to_tangent(this.handle, x1, y1, x2, y2, radius);
        return this;
    }
    /** SVG-style elliptical arc. */
    arcToRotated([rx, ry], xAxisRotate, useSmallArc, isCCW, [x, y]) {
        N().path_arc_to_radius(this.handle, rx, ry, xAxisRotate, !useSmallArc, isCCW, x, y);
        return this;
    }
    close() {
        N().path_close(this.handle);
        return this;
    }
    addRect(rect, isCCW = false) {
        const r = toRect(rect);
        N().path_add_rect(this.handle, r.left, r.top, r.right, r.bottom, isCCW);
        return this;
    }
    addRRect(rrect, isCCW = false) {
        N().path_add_rrect(this.handle, rrect.toArray(), isCCW);
        return this;
    }
    addOval(oval, isCCW = false) {
        const r = toRect(oval);
        N().path_add_oval(this.handle, r.left, r.top, r.right, r.bottom, isCCW);
        return this;
    }
    addCircle([cx, cy], radius, isCCW = false) {
        N().path_add_circle(this.handle, cx, cy, radius, isCCW);
        return this;
    }
    addArc(oval, startAngle, sweepAngle) {
        const r = toRect(oval);
        N().path_add_arc(this.handle, r.left, r.top, r.right, r.bottom, startAngle, sweepAngle);
        return this;
    }
    addPoly(points, close) {
        N().path_add_poly(this.handle, flatPoints(points), close);
        return this;
    }
    addPath(other, matrix) {
        N().path_add_path(this.handle, other.handle, matrixArray(matrix));
        return this;
    }
    setFillType(ft) {
        N().path_set_fill_type(this.handle, ft);
        return this;
    }
    transform(m) {
        N().path_transform(this.handle, matrixArray(m));
        return this;
    }
    offset([dx, dy]) {
        N().path_offset(this.handle, dx, dy);
        return this;
    }
    makeTransform(m) {
        return new Path(N().path_make_transform(this.handle, matrixArray(m)));
    }
    simplify() {
        try {
            return new Path(N().path_simplify(this.handle));
        }
        catch {
            return null;
        }
    }
    bounds() {
        const [l, t, r, b] = N().path_bounds(this.handle);
        return new Rect(l, t, r, b);
    }
    computeTightBounds() {
        const [l, t, r, b] = N().path_tight_bounds(this.handle);
        return new Rect(l, t, r, b);
    }
    contains([x, y]) {
        return N().path_contains(this.handle, x, y);
    }
    isEmpty() {
        return N().path_is_empty(this.handle);
    }
    countPoints() {
        return N().path_count_points(this.handle);
    }
    points() {
        const p = N().path_points(this.handle);
        const out = [];
        for (let i = 0; i < p.length; i += 2)
            out.push([p[i], p[i + 1]]);
        return out;
    }
    verbs() {
        return [...N().path_verbs(this.handle)];
    }
    /** Total length of all contours. */
    length() {
        const env_1 = { stack: [], error: void 0, hasError: false };
        try {
            let total = 0;
            const it = __addDisposableResource(env_1, new ContourMeasureIter(this, false), false);
            for (let m = it.next(); m; m = it.next()) {
                total += m.length();
                m.delete();
            }
            return total;
        }
        catch (e_1) {
            env_1.error = e_1;
            env_1.hasError = true;
        }
        finally {
            __disposeResources(env_1);
        }
    }
}
/**
 * A prepared morph between two paths. Matching the paths happens once, here; `at(t)` is cheap, so build one
 * morph and call `at` every frame.
 */
export class PathMorph extends SkObject {
    constructor(from, to) {
        super(N().path_morph_new(from.handle, to.handle));
    }
    /** The shape at `t`: 0 is `from`, 1 is `to`. */
    at(t) {
        return Path._wrap(N().path_morph_at(this.handle, t));
    }
}
/** Measures contours of a path: length, position/tangent at a distance, sub-segments. */
export class ContourMeasureIter extends SkObject {
    constructor(path, forceClosed = false, resScale = 1) {
        super(N().contour_measure_iter_new(path.handle, forceClosed, resScale));
    }
    next() {
        const hh = N().contour_measure_iter_next(this.handle);
        return hh ? new ContourMeasure(hh) : null;
    }
}
export class ContourMeasure extends SkObject {
    length() {
        return N().contour_measure_length(this.handle);
    }
    isClosed() {
        return N().contour_measure_is_closed(this.handle);
    }
    /** `[x, y, tangentX, tangentY]` at `distance`, or null. */
    getPosTan(distance) {
        const v = N().contour_measure_pos_tan(this.handle, distance);
        return v.length ? [v[0], v[1], v[2], v[3]] : null;
    }
    getSegment(start, stop, startWithMoveTo = true) {
        return Path._wrap(N().contour_measure_segment(this.handle, start, stop, startWithMoveTo));
    }
}
// Images
export class Image extends SkObject {
    /** @internal */
    static _fromHandle(handle) {
        return new Image(handle);
    }
    /** Node only: reads and decodes a file. */
    static async fromPath(path) {
        const { readFile } = await importNode('node:fs/promises');
        return Image.fromEncoded(await readFile(path));
    }
    /** Fetches and decodes. */
    static async fromUrl(url) {
        const res = await fetch(url);
        if (!res.ok)
            throw new SkiaError(`fetch ${url}: ${res.status}`);
        return Image.fromEncoded(new Uint8Array(await res.arrayBuffer()));
    }
    static fromEncoded(bytes) {
        return new Image(N().image_decode(bytes));
    }
    width() {
        return N().image_width(this.handle);
    }
    height() {
        return N().image_height(this.handle);
    }
    dimensions() {
        return [this.width(), this.height()];
    }
    bounds() {
        return Rect.fromWH(this.width(), this.height());
    }
    imageInfo() {
        const [ct, at] = N().image_info(this.handle);
        return new ImageInfo(this.width(), this.height(), ct, at);
    }
    isTextureBacked() {
        return N().image_is_texture_backed(this.handle);
    }
    encodeToData(format = EncodedImageFormat.PNG, quality = 100) {
        try {
            return N().image_encode(this.handle, format, quality);
        }
        catch {
            return null;
        }
    }
    /** Reads pixels (default: whole image as RGBA8888 unpremultiplied). */
    readPixels(x = 0, y = 0, info) {
        const i = info ?? new ImageInfo(this.width(), this.height(), ColorType.RGBA_8888, AlphaType.Unpremul);
        return N().image_read_pixels(this.handle, x, y, i.width, i.height, i.colorType, i.alphaType);
    }
    makeShader(tmx = TileMode.Clamp, tmy = TileMode.Clamp, sampling, localMatrix) {
        return new Shader(N().image_make_shader(this.handle, tmx, tmy, samplingCode(sampling), matrixArray(localMatrix)));
    }
    makeRasterImage() {
        return new Image(N().image_make_raster(this.handle));
    }
    makeTextureImage(context, mipmapped = false) {
        return new Image(N().image_make_texture(this.handle, context.handle, mipmapped));
    }
    makeSubset(rect) {
        return new Image(N().image_make_subset(this.handle, rectArray(rect)));
    }
    makeWithFilter(filter, subset) {
        return new Image(N().image_make_with_filter(this.handle, filter.handle, rectArray(subset)));
    }
}
export const images = {
    deferredFromEncodedData(bytes) {
        try {
            return new Image(N().image_decode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)));
        }
        catch {
            return null;
        }
    },
    /** Copies raw pixels into a new raster image. */
    rasterFromPixels(info, pixels, rowBytes = info.minRowBytes()) {
        try {
            return new Image(N().image_from_pixels(info.width, info.height, info.colorType, info.alphaType, info.colorSpace, pixels, rowBytes));
        }
        catch {
            return null;
        }
    },
    rasterFromData(info, pixels, rowBytes = info.minRowBytes()) {
        return images.rasterFromPixels(info, pixels, rowBytes);
    },
    textureFromImage(context, image, mipmapped = false) {
        try {
            return image.makeTextureImage(context, mipmapped);
        }
        catch {
            return null;
        }
    },
};
/** Decodes animated GIF / WebP frames. */
export class Codec extends SkObject {
    static fromData(bytes) {
        try {
            return new Codec(N().codec_new(bytes));
        }
        catch {
            return null;
        }
    }
    frameCount() {
        return N().codec_frame_count(this.handle);
    }
    /** Per-frame durations in milliseconds. */
    frameDurations() {
        return [...N().codec_frame_durations(this.handle)];
    }
    /** Loop count, or -1 if the file doesn't specify one. */
    repetitionCount() {
        return N().codec_repetition_count(this.handle);
    }
    dimensions() {
        const [w, hh] = N().codec_dimensions(this.handle);
        return [w, hh];
    }
    getFrame(index) {
        return new Image(N().codec_get_frame(this.handle, index));
    }
}
// Shaders, effects
export class Shader extends SkObject {
    static linearGradient(points, colors, positions, mode = TileMode.Clamp, flags = 0, localMatrix) {
        const [[x0, y0], [x1, y1]] = points;
        try {
            return new Shader(N().shader_linear_gradient(x0, y0, x1, y1, colors4fArray(colors), positions ? f32(positions) : EMPTY_F32, mode, flags, matrixArray(localMatrix)));
        }
        catch {
            return null;
        }
    }
    static radialGradient([cx, cy], radius, colors, positions, mode = TileMode.Clamp, flags = 0, localMatrix) {
        try {
            return new Shader(N().shader_radial_gradient(cx, cy, radius, colors4fArray(colors), positions ? f32(positions) : EMPTY_F32, mode, flags, matrixArray(localMatrix)));
        }
        catch {
            return null;
        }
    }
    static twoPointConicalGradient([sx, sy], startRadius, [ex, ey], endRadius, colors, positions, mode = TileMode.Clamp, flags = 0, localMatrix) {
        try {
            return new Shader(N().shader_two_point_conical_gradient(sx, sy, startRadius, ex, ey, endRadius, colors4fArray(colors), positions ? f32(positions) : EMPTY_F32, mode, flags, matrixArray(localMatrix)));
        }
        catch {
            return null;
        }
    }
    static sweepGradient([cx, cy], colors, positions, mode = TileMode.Clamp, angles = [0, 360], flags = 0, localMatrix) {
        try {
            return new Shader(N().shader_sweep_gradient(cx, cy, colors4fArray(colors), positions ? f32(positions) : EMPTY_F32, mode, angles[0], angles[1], flags, matrixArray(localMatrix)));
        }
        catch {
            return null;
        }
    }
    withLocalMatrix(m) {
        return new Shader(N().shader_with_local_matrix(this.handle, matrixArray(m)));
    }
    withColorFilter(cf) {
        return new Shader(N().shader_with_color_filter(this.handle, cf.handle));
    }
}
export const shaders = {
    color(c) {
        return new Shader(N().shader_color(new Float32Array(toColor4f(c))));
    },
    blend(mode, dst, src) {
        return new Shader(N().shader_blend(blendCode(mode), dst.handle, src.handle));
    },
    fractalNoise([fx, fy], numOctaves, seed, tileSize) {
        try {
            return new Shader(N().shader_fractal_noise(fx, fy, numOctaves, seed, tileSize?.[0] ?? 0, tileSize?.[1] ?? 0));
        }
        catch {
            return null;
        }
    },
    turbulence([fx, fy], numOctaves, seed, tileSize) {
        try {
            return new Shader(N().shader_turbulence(fx, fy, numOctaves, seed, tileSize?.[0] ?? 0, tileSize?.[1] ?? 0));
        }
        catch {
            return null;
        }
    },
    image(image, tmx = TileMode.Clamp, tmy = TileMode.Clamp, sampling, localMatrix) {
        return image.makeShader(tmx, tmy, sampling, localMatrix);
    },
};
export class ColorFilter extends SkObject {
}
export class ImageFilter extends SkObject {
}
export class MaskFilter extends SkObject {
}
export class PathEffect extends SkObject {
}
export class Blender extends SkObject {
}
/** An SkSL program. Compile once, then make shaders/filters/blenders with different uniforms. */
export class RuntimeEffect extends SkObject {
    #uniforms = null;
    #children = null;
    /** Compiles SkSL; throws `SkiaError` with the compiler message on failure. */
    static makeForShader(sksl) {
        return new RuntimeEffect(N().runtime_effect_make(0, sksl));
    }
    static makeForColorFilter(sksl) {
        return new RuntimeEffect(N().runtime_effect_make(1, sksl));
    }
    static makeForBlender(sksl) {
        return new RuntimeEffect(N().runtime_effect_make(2, sksl));
    }
    uniforms() {
        this.#uniforms ??= JSON.parse(N().runtime_effect_uniforms(this.handle));
        return this.#uniforms;
    }
    children() {
        this.#children ??= JSON.parse(N().runtime_effect_children(this.handle));
        return this.#children;
    }
    uniformSize() {
        return N().runtime_effect_uniform_size(this.handle);
    }
    /** Packs uniform values (by name) into the byte layout the program expects. Unknown names are ignored. */
    packUniforms(values) {
        if (values instanceof Uint8Array)
            return values;
        const size = this.uniformSize();
        if (values instanceof Float32Array)
            return new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
        const buf = new ArrayBuffer(size);
        const fv = new Float32Array(buf);
        const iv = new Int32Array(buf);
        for (const u of this.uniforms()) {
            const v = values?.[u.name];
            if (v === undefined)
                continue;
            const arr = typeof v === 'number' ? [v] : v;
            const base = u.offset / 4;
            const n = Math.min(arr.length, u.size / 4);
            const isInt = u.type.startsWith('Int');
            for (let i = 0; i < n; i++)
                (isInt ? iv : fv)[base + i] = arr[i];
        }
        return new Uint8Array(buf);
    }
    #childHandles(children) {
        const spec = this.children();
        const out = new Uint32Array(spec.length);
        if (!children)
            return out;
        if (Array.isArray(children))
            for (let i = 0; i < children.length; i++)
                out[i] = h(children[i]);
        else
            for (const c of spec)
                out[c.index] = h(children[c.name]);
        return out;
    }
    makeShader(uniforms, children, localMatrix) {
        return new Shader(N().runtime_effect_make_shader(this.handle, this.packUniforms(uniforms), this.#childHandles(children), matrixArray(localMatrix)));
    }
    makeColorFilter(uniforms, children) {
        return new ColorFilter(N().runtime_effect_make_color_filter(this.handle, this.packUniforms(uniforms), this.#childHandles(children)));
    }
    makeBlender(uniforms, children) {
        return new Blender(N().runtime_effect_make_blender(this.handle, this.packUniforms(uniforms), this.#childHandles(children)));
    }
}
function mk(fn) {
    try {
        return fn();
    }
    catch {
        return null;
    }
}
export const imageFilters = {
    blur([sx, sy], tileMode = TileMode.Decal, input, cropRect) {
        return mk(() => new ImageFilter(N().image_filter_blur(sx, sy, tileMode, h(input), rectArray(cropRect))));
    },
    dropShadow([dx, dy], [sx, sy], color, input, cropRect) {
        return mk(() => new ImageFilter(N().image_filter_drop_shadow(dx, dy, sx, sy, toColorInt(color), h(input), rectArray(cropRect))));
    },
    dropShadowOnly([dx, dy], [sx, sy], color, input, cropRect) {
        return mk(() => new ImageFilter(N().image_filter_drop_shadow_only(dx, dy, sx, sy, toColorInt(color), h(input), rectArray(cropRect))));
    },
    colorFilter(cf, input, cropRect) {
        return mk(() => new ImageFilter(N().image_filter_color_filter(cf.handle, h(input), rectArray(cropRect))));
    },
    compose(outer, inner) {
        return mk(() => new ImageFilter(N().image_filter_compose(outer.handle, inner.handle)));
    },
    merge(filters, cropRect) {
        return mk(() => new ImageFilter(N().image_filter_merge(new Uint32Array(filters.map(h)), rectArray(cropRect))));
    },
    offset([dx, dy], input, cropRect) {
        return mk(() => new ImageFilter(N().image_filter_offset(dx, dy, h(input), rectArray(cropRect))));
    },
    matrixTransform(m, sampling, input) {
        return mk(() => new ImageFilter(N().image_filter_matrix_transform(matrixArray(m), samplingCode(sampling), h(input))));
    },
    displacementMap(channels, scale, displacement, color, cropRect) {
        return mk(() => new ImageFilter(N().image_filter_displacement_map(channels[0], channels[1], scale, h(displacement), h(color), rectArray(cropRect))));
    },
    dilate([rx, ry], input, cropRect) {
        return mk(() => new ImageFilter(N().image_filter_dilate(rx, ry, h(input), rectArray(cropRect))));
    },
    erode([rx, ry], input, cropRect) {
        return mk(() => new ImageFilter(N().image_filter_erode(rx, ry, h(input), rectArray(cropRect))));
    },
    shader(shader, dither = false, cropRect) {
        return mk(() => new ImageFilter(N().image_filter_shader(shader.handle, dither, rectArray(cropRect))));
    },
    image(image, sampling) {
        return mk(() => new ImageFilter(N().image_filter_image(image.handle, samplingCode(sampling))));
    },
    blend(mode, background, foreground, cropRect) {
        return mk(() => new ImageFilter(N().image_filter_blend(blendCode(mode), h(background), h(foreground), rectArray(cropRect))));
    },
    /** Runs `effect` as a filter, with `childName` bound to the input. */
    runtimeShader(effect, childName, uniforms, input) {
        return mk(() => new ImageFilter(N().image_filter_runtime_shader(effect.handle, effect.packUniforms(uniforms), childName, h(input))));
    },
};
export const colorFilters = {
    blend(color, mode) {
        return mk(() => new ColorFilter(N().color_filter_blend(toColorInt(color), blendCode(mode))));
    },
    /** 4x5 row-major matrix (20 numbers); the 5th column is a bias in 0–1 units. */
    matrix(m) {
        return new ColorFilter(N().color_filter_matrix(f32(m)));
    },
    lighting(mul, add) {
        return mk(() => new ColorFilter(N().color_filter_lighting(toColorInt(mul), toColorInt(add))));
    },
    /** Per-channel lookup tables, 256 entries each (null = identity). */
    table(a, r, g, b) {
        const t = new Uint8Array(1024);
        [a, r, g, b].forEach((tab, i) => {
            for (let k = 0; k < 256; k++)
                t[i * 256 + k] = tab ? tab[k] : k;
        });
        return mk(() => new ColorFilter(N().color_filter_table(t)));
    },
    compose(outer, inner) {
        return mk(() => new ColorFilter(N().color_filter_compose(outer.handle, inner.handle)));
    },
    srgbToLinearGamma() {
        return new ColorFilter(N().color_filter_srgb_to_linear());
    },
    linearToSRGBGamma() {
        return new ColorFilter(N().color_filter_linear_to_srgb());
    },
    luma() {
        return new ColorFilter(N().color_filter_luma());
    },
    /** Saturation matrix (0 = grayscale, 1 = unchanged). */
    saturation(s) {
        const r = 0.2126, g = 0.7152, b = 0.0722;
        const m = [
            r + (1 - r) * s,
            g - g * s,
            b - b * s,
            0,
            0,
            r - r * s,
            g + (1 - g) * s,
            b - b * s,
            0,
            0,
            r - r * s,
            g - g * s,
            b + (1 - b) * s,
            0,
            0,
            0,
            0,
            0,
            1,
            0,
        ];
        return colorFilters.matrix(m);
    },
};
export const maskFilters = {
    blur(style, sigma, respectCTM = true) {
        return mk(() => new MaskFilter(N().mask_filter_blur(style, sigma, respectCTM)));
    },
    shader(shader) {
        return new MaskFilter(N().mask_filter_shader(shader.handle));
    },
};
export const pathEffects = {
    dash(intervals, phase = 0) {
        return mk(() => new PathEffect(N().path_effect_dash(f32(intervals), phase)));
    },
    corner(radius) {
        return mk(() => new PathEffect(N().path_effect_corner(radius)));
    },
    discrete(segLength, deviation, seed = 0) {
        return mk(() => new PathEffect(N().path_effect_discrete(segLength, deviation, seed)));
    },
    /** Keeps the part of each contour between `start` and `stop` (0–1). */
    trim(start, stop, inverted = false) {
        return mk(() => new PathEffect(N().path_effect_trim(start, stop, inverted)));
    },
    compose(outer, inner) {
        return new PathEffect(N().path_effect_compose(outer.handle, inner.handle));
    },
    sum(first, second) {
        return new PathEffect(N().path_effect_sum(first.handle, second.handle));
    },
    path1D(path, advance, phase, style) {
        return mk(() => new PathEffect(N().path_effect_path_1d(path.handle, advance, phase, style)));
    },
};
export const blenders = {
    mode(mode) {
        return new Blender(N().blender_mode(blendCode(mode)));
    },
    arithmetic(k1, k2, k3, k4, enforcePremul = true) {
        return mk(() => new Blender(N().blender_arithmetic(k1, k2, k3, k4, enforcePremul)));
    },
};
// Pictures and PDF
export class Picture extends SkObject {
    static fromData(bytes) {
        return mk(() => new Picture(N().picture_from_data(bytes)));
    }
    serialize() {
        return N().picture_serialize(this.handle);
    }
    cullRect() {
        const [l, t, r, b] = N().picture_cull_rect(this.handle);
        return new Rect(l, t, r, b);
    }
    approximateOpCount() {
        return N().picture_approximate_op_count(this.handle);
    }
}
export class PictureRecorder extends SkObject {
    constructor() {
        super(N().picture_recorder_new());
    }
    beginRecording(bounds) {
        const r = toRect(bounds);
        return new Canvas(N().picture_recorder_begin(this.handle, r.left, r.top, r.right, r.bottom));
    }
    finishRecordingAsPicture() {
        return mk(() => new Picture(N().picture_recorder_finish(this.handle)));
    }
}
export class PdfDocument extends SkObject {
    beginPage(width, height) {
        return new Canvas(N().pdf_document_begin_page(this.handle, width, height));
    }
    endPage() {
        N().pdf_document_end_page(this.handle);
    }
    /** Finishes the document and returns the PDF bytes. */
    close() {
        return N().pdf_document_close(this.handle);
    }
}
export const pdf = {
    newDocument(metadata = {}) {
        return new PdfDocument(N().pdf_document_new(metadata.title ?? '', metadata.author ?? ''));
    },
};
export { M44, Matrix, Rect, RRect };
//# sourceMappingURL=skia.js.map