import { N } from "../native/runtime.js";
import { toColorInt } from "./color.js";
import { FontSlant } from "./enums.js";
import { Rect } from "./geometry.js";
import { h, SkObject } from "./object.js";
import { Paint, Path } from "./skia.js";
/** Packs a 4-character OpenType tag into a 32-bit number. */
export function tag(t) {
    if (t.length !== 4)
        throw new TypeError(`OpenType tags have 4 characters: '${t}'`);
    return ((t.charCodeAt(0) << 24) | (t.charCodeAt(1) << 16) | (t.charCodeAt(2) << 8) | t.charCodeAt(3)) >>> 0;
}
function tagsAndValues(rec) {
    const entries = Object.entries(rec ?? {});
    return [new Uint32Array(entries.map(([k]) => tag(k))), new Float32Array(entries.map(([, v]) => v))];
}
export class FontStyle {
    weight;
    width;
    slant;
    constructor(weight = 400, width = 5, slant = FontSlant.Upright) {
        this.weight = weight;
        this.width = width;
        this.slant = slant;
    }
    static normal() {
        return new FontStyle();
    }
    static bold() {
        return new FontStyle(700);
    }
    static italic() {
        return new FontStyle(400, 5, FontSlant.Italic);
    }
    static boldItalic() {
        return new FontStyle(700, 5, FontSlant.Italic);
    }
}
export class Typeface extends SkObject {
    familyName() {
        return N().typeface_family_name(this.handle);
    }
    fontStyle() {
        const [w, wd, s] = N().typeface_style(this.handle);
        return new FontStyle(w, wd, s);
    }
    variationAxes() {
        return JSON.parse(N().typeface_variation_axes(this.handle));
    }
    /** A clone with variable-font axes set, e.g. `{ wght: 700 }`. */
    makeVariation(axes) {
        const [t, v] = tagsAndValues(axes);
        return new Typeface(N().typeface_make_variation(this.handle, t, v));
    }
}
export class FontMgr extends SkObject {
    static #default = null;
    /** The platform font manager (system fonts on Node; an empty manager on the web). */
    static default() {
        FontMgr.#default ??= new FontMgr(N().font_mgr_default());
        return FontMgr.#default;
    }
    countFamilies() {
        return N().font_mgr_count_families(this.handle);
    }
    familyNames() {
        return N().font_mgr_family_names(this.handle).split('\n').filter(Boolean);
    }
    newFromData(bytes, index = 0) {
        try {
            return new Typeface(N().font_mgr_new_from_data(this.handle, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), index));
        }
        catch {
            return null;
        }
    }
    matchFamilyStyle(family, style = FontStyle.normal()) {
        const hh = N().font_mgr_match_family_style(this.handle, family, style.weight, style.width, style.slant);
        return hh ? new Typeface(hh) : null;
    }
    legacyMakeTypeface(family, style = FontStyle.normal()) {
        const hh = N().font_mgr_legacy_make_typeface(this.handle, family ?? '', style.weight, style.width, style.slant);
        return hh ? new Typeface(hh) : null;
    }
}
export class Font extends SkObject {
    constructor(typeface = null, size = 12, _handle) {
        super(_handle ?? N().font_new(h(typeface), size));
    }
    setSize(size) {
        N().font_set_size(this.handle, size);
        return this;
    }
    getSize() {
        return N().font_get_size(this.handle);
    }
    setTypeface(t) {
        N().font_set_typeface(this.handle, t.handle);
        return this;
    }
    setEdging(e) {
        N().font_set_edging(this.handle, e);
        return this;
    }
    setSubpixel(v) {
        N().font_set_subpixel(this.handle, v);
        return this;
    }
    setHinting(v) {
        N().font_set_hinting(this.handle, v);
        return this;
    }
    setEmbolden(v) {
        N().font_set_embolden(this.handle, v);
        return this;
    }
    setScaleX(v) {
        N().font_set_scale_x(this.handle, v);
        return this;
    }
    setSkewX(v) {
        N().font_set_skew_x(this.handle, v);
        return this;
    }
    /** `[advance, bounds]`. */
    measureStr(text, paint) {
        const [a, l, t, r, b] = N().font_measure_str(this.handle, text, h(paint));
        return [a, new Rect(l, t, r, b)];
    }
    getMetrics() {
        const m = N().font_metrics(this.handle);
        return {
            ascent: m[0],
            descent: m[1],
            leading: m[2],
            top: m[3],
            bottom: m[4],
            avgCharWidth: m[5],
            maxCharWidth: m[6],
            xHeight: m[7],
            capHeight: m[8],
            underlineThickness: m[9],
            underlinePosition: m[10],
        };
    }
    getGlyphIDs(text) {
        return N().font_get_glyphs(this.handle, text);
    }
    getGlyphWidths(glyphs) {
        return N().font_get_widths(this.handle, new Uint32Array(glyphs));
    }
    getPath(glyph) {
        const hh = N().font_get_path(this.handle, glyph);
        return hh ? Path._wrap(hh) : null;
    }
}
export class TextBlob extends SkObject {
    static MakeFromText(text, font) {
        try {
            return new TextBlob(N().text_blob_from_str(text, font.handle));
        }
        catch {
            return null;
        }
    }
    static fromText(text, font) {
        return TextBlob.MakeFromText(text, font);
    }
    static fromPosGlyphs(glyphs, positions, font) {
        try {
            return new TextBlob(N().text_blob_from_pos_glyphs(new Uint32Array(glyphs), new Float32Array(positions.flat()), font.handle));
        }
        catch {
            return null;
        }
    }
    bounds() {
        const [l, t, r, b] = N().text_blob_bounds(this.handle);
        return new Rect(l, t, r, b);
    }
}
// Paragraph layout
const TextAlign = Object.freeze({ Left: 0, Right: 1, Center: 2, Justify: 3, Start: 4, End: 5 });
const TextDirection = Object.freeze({ LTR: 0, RTL: 1 });
const Decoration = Object.freeze({ None: 0, Underline: 1, Overline: 2, LineThrough: 4 });
const DecorationStyle = Object.freeze({ Solid: 0, Double: 1, Dotted: 2, Dashed: 3, Wavy: 4 });
const PlaceholderAlignment = Object.freeze({
    Baseline: 0,
    AboveBaseline: 1,
    BelowBaseline: 2,
    Top: 3,
    Bottom: 4,
    Middle: 5,
});
const TextBaseline = Object.freeze({ Alphabetic: 0, Ideographic: 1 });
const RectHeightStyle = Object.freeze({
    Tight: 0,
    Max: 1,
    IncludeLineSpacingMiddle: 2,
    IncludeLineSpacingTop: 3,
    IncludeLineSpacingBottom: 4,
    Strut: 5,
});
const RectWidthStyle = Object.freeze({ Tight: 0, Max: 1 });
const TextHeightBehavior = Object.freeze({
    All: 0,
    DisableFirstAscent: 1,
    DisableLastDescent: 2,
    DisableAll: 3,
});
class TypefaceFontProvider extends SkObject {
    constructor() {
        super(N().typeface_font_provider_new());
    }
    /** Registers a typeface under `alias` (default: its own family name). */
    registerTypeface(typeface, alias) {
        N().typeface_font_provider_register(this.handle, typeface.handle, alias ?? '');
    }
}
class FontCollection extends SkObject {
    constructor() {
        super(N().font_collection_new());
    }
    setDefaultFontManager(fontMgr, defaultFamily) {
        N().font_collection_set_default_font_manager(this.handle, fontMgr.handle, defaultFamily ?? '');
    }
    setDefaultFontManagerAndFamily(fontMgr, family) {
        this.setDefaultFontManager(fontMgr, family);
    }
    setAssetFontManager(provider) {
        N().font_collection_set_asset_font_manager(this.handle, provider.handle);
    }
    setDynamicFontManager(provider) {
        N().font_collection_set_dynamic_font_manager(this.handle, provider.handle);
    }
    enableFontFallback() {
        N().font_collection_enable_font_fallback(this.handle, true);
    }
    disableFontFallback() {
        N().font_collection_enable_font_fallback(this.handle, false);
    }
    clearCaches() {
        N().font_collection_clear_caches(this.handle);
    }
}
class TextStyle extends SkObject {
    constructor(_handle) {
        super(_handle ?? N().text_style_new());
    }
    copy() {
        return new TextStyle(N().text_style_copy(this.handle));
    }
    setColor(c) {
        N().text_style_set_color(this.handle, toColorInt(c));
        return this;
    }
    setForegroundPaint(p) {
        N().text_style_set_foreground_paint(this.handle, h(p));
        return this;
    }
    setBackgroundPaint(p) {
        N().text_style_set_background_paint(this.handle, h(p));
        return this;
    }
    setFontFamilies(families) {
        N().text_style_set_font_families(this.handle, families.join('\n'));
        return this;
    }
    setFontSize(size) {
        N().text_style_set_font_size(this.handle, size);
        return this;
    }
    setFontStyle(style) {
        N().text_style_set_font_style(this.handle, style.weight, style.width, style.slant);
        return this;
    }
    /** Line height as a multiple of font size. */
    setHeight(height) {
        N().text_style_set_height(this.handle, height, true);
        return this;
    }
    setHeightOverride(enabled, height = 1) {
        N().text_style_set_height(this.handle, height, enabled);
        return this;
    }
    setHalfLeading(v) {
        N().text_style_set_half_leading(this.handle, v);
        return this;
    }
    setLetterSpacing(v) {
        N().text_style_set_letter_spacing(this.handle, v);
        return this;
    }
    setWordSpacing(v) {
        N().text_style_set_word_spacing(this.handle, v);
        return this;
    }
    setDecoration(bits, style = DecorationStyle.Solid, color = 0, thicknessMultiplier = 1) {
        N().text_style_set_decoration(this.handle, bits, style, color === 0 ? 0 : toColorInt(color), thicknessMultiplier);
        return this;
    }
    setShadows(shadows) {
        N().text_style_set_shadows(this.handle, new Uint32Array(shadows.map((s) => toColorInt(s.color))), new Float32Array(shadows.flatMap((s) => [s.offset?.[0] ?? 0, s.offset?.[1] ?? 0, s.blurSigma ?? 0])));
        return this;
    }
    setFontFeatures(features) {
        const e = Object.entries(features);
        N().text_style_set_font_features(this.handle, new Uint32Array(e.map(([k]) => tag(k))), new Uint32Array(e.map(([, v]) => v)));
        return this;
    }
    /** Variable font axes, e.g. `{ variationDesignPosition: { wght: 800 } }`. */
    setFontArguments(args) {
        const [t, v] = tagsAndValues(args?.variationDesignPosition);
        N().text_style_set_font_variations(this.handle, t, v);
        return this;
    }
    setLocale(locale) {
        N().text_style_set_locale(this.handle, locale);
        return this;
    }
    setBaselineShift(v) {
        N().text_style_set_baseline_shift(this.handle, v);
        return this;
    }
}
class StrutStyle {
    enabled = true;
    fontFamilies = [];
    fontSize = 14;
    height = 0;
    leading = 0;
    forceStrutHeight = false;
}
class ParagraphStyle extends SkObject {
    constructor() {
        super(N().paragraph_style_new());
    }
    setTextStyle(s) {
        N().paragraph_style_set_text_style(this.handle, s.handle);
        return this;
    }
    setTextAlign(a) {
        N().paragraph_style_set_text_align(this.handle, a);
        return this;
    }
    setTextDirection(d) {
        N().paragraph_style_set_text_direction(this.handle, d);
        return this;
    }
    /** Lays text out with unhinted advances, so line breaks and positions match on every platform. */
    turnHintingOff() {
        N().paragraph_style_turn_hinting_off(this.handle);
        return this;
    }
    setMaxLines(n) {
        N().paragraph_style_set_max_lines(this.handle, n ?? 0);
        return this;
    }
    setEllipsis(e) {
        N().paragraph_style_set_ellipsis(this.handle, e);
        return this;
    }
    setHeight(v) {
        N().paragraph_style_set_height(this.handle, v);
        return this;
    }
    setTextHeightBehavior(b) {
        N().paragraph_style_set_text_height_behavior(this.handle, b);
        return this;
    }
    setReplaceTabCharacters(v) {
        N().paragraph_style_set_replace_tab_characters(this.handle, v);
        return this;
    }
    setApplyRoundingHack(v) {
        N().paragraph_style_set_apply_rounding_hack(this.handle, v);
        return this;
    }
    setStrutStyle(s) {
        N().paragraph_style_set_strut(this.handle, s.enabled, s.fontFamilies.join('\n'), s.fontSize, s.height, s.leading, s.forceStrutHeight);
        return this;
    }
}
class PlaceholderStyle {
    width;
    height;
    alignment;
    baseline;
    baselineOffset;
    constructor(width, height, alignment = PlaceholderAlignment.Baseline, baseline = TextBaseline.Alphabetic, baselineOffset = 0) {
        this.width = width;
        this.height = height;
        this.alignment = alignment;
        this.baseline = baseline;
        this.baselineOffset = baselineOffset;
    }
}
class ParagraphBuilder extends SkObject {
    constructor(style, fontCollection) {
        super(N().paragraph_builder_new(style.handle, fontCollection.handle));
    }
    pushStyle(s) {
        N().paragraph_builder_push_style(this.handle, s.handle);
        return this;
    }
    pop() {
        N().paragraph_builder_pop(this.handle);
        return this;
    }
    addText(text) {
        N().paragraph_builder_add_text(this.handle, text);
        return this;
    }
    addPlaceholder(p) {
        N().paragraph_builder_add_placeholder(this.handle, p.width, p.height, p.alignment, p.baseline, p.baselineOffset);
        return this;
    }
    build() {
        return new Paragraph(N().paragraph_builder_build(this.handle));
    }
    reset() {
        N().paragraph_builder_reset(this.handle);
        return this;
    }
}
class Paragraph extends SkObject {
    layout(width) {
        N().paragraph_layout(this.handle, width);
    }
    paint(canvas, [x, y]) {
        N().paragraph_paint(this.handle, canvas.handle, x, y);
    }
    /**
     * Paints the text as glyph outlines, which gives the same pixels on every platform. Returns false, having
     * drawn nothing, when the paragraph uses decorations, backgrounds or glyphs without outlines (color emoji).
     */
    paintOutlines(canvas, [x, y]) {
        return N().paragraph_paint_outlines(this.handle, canvas.handle, x, y);
    }
    /**
     * Paints the text in units, each with its own look. `unitStarts` are ascending UTF-16 offsets where units
     * begin. `styles` holds five numbers per unit (opacity, dx, dy, scale, rotation in degrees) and `colors` one
     * ARGB color per unit (0 keeps the text's color). Units turn around their own center.
     */
    paintSplit(canvas, [x, y], unitStarts, styles, colors) {
        N().paragraph_paint_split(this.handle, canvas.handle, x, y, unitStarts instanceof Uint32Array ? unitStarts : Uint32Array.from(unitStarts), styles instanceof Float32Array ? styles : Float32Array.from(styles), colors instanceof Uint32Array ? colors : Uint32Array.from(colors));
    }
    #m(i) {
        return N().paragraph_metrics(this.handle)[i];
    }
    /** All scalar metrics in one call. */
    metrics() {
        const m = N().paragraph_metrics(this.handle);
        return {
            height: m[0],
            maxWidth: m[1],
            minIntrinsicWidth: m[2],
            maxIntrinsicWidth: m[3],
            longestLine: m[4],
            alphabeticBaseline: m[5],
            ideographicBaseline: m[6],
            didExceedMaxLines: m[7] === 1,
            lineNumber: m[8],
        };
    }
    getHeight() {
        return this.#m(0);
    }
    height() {
        return this.#m(0);
    }
    maxWidth() {
        return this.#m(1);
    }
    minIntrinsicWidth() {
        return this.#m(2);
    }
    maxIntrinsicWidth() {
        return this.#m(3);
    }
    longestLine() {
        return this.#m(4);
    }
    alphabeticBaseline() {
        return this.#m(5);
    }
    ideographicBaseline() {
        return this.#m(6);
    }
    didExceedMaxLines() {
        return this.#m(7) === 1;
    }
    lineNumber() {
        return this.#m(8);
    }
    getLineMetrics() {
        const v = N().paragraph_line_metrics(this.handle);
        const out = [];
        for (let i = 0; i < v.length; i += 12) {
            out.push({
                startIndex: v[i],
                endIndex: v[i + 1],
                endExcludingWhitespaces: v[i + 2],
                endIncludingNewline: v[i + 3],
                isHardBreak: v[i + 4] === 1,
                ascent: v[i + 5],
                descent: v[i + 6],
                height: v[i + 7],
                width: v[i + 8],
                left: v[i + 9],
                baseline: v[i + 10],
                lineNumber: v[i + 11],
            });
        }
        return out;
    }
    /** Boxes for a range of the text (JavaScript string indices). */
    getRectsForRange([start, end], heightStyle = RectHeightStyle.Tight, widthStyle = RectWidthStyle.Tight) {
        return boxes(N().paragraph_rects_for_range(this.handle, start, end, heightStyle, widthStyle));
    }
    getRectsForPlaceholders() {
        return boxes(N().paragraph_rects_for_placeholders(this.handle));
    }
    getGlyphPositionAtCoordinate([x, y]) {
        const [p, a] = N().paragraph_glyph_position_at_coordinate(this.handle, x, y);
        return { position: p, affinity: a === 1 ? 'downstream' : 'upstream' };
    }
    getWordBoundary(offset) {
        const [s, e] = N().paragraph_word_boundary(this.handle, offset);
        return [s, e];
    }
    getFonts() {
        return JSON.parse(N().paragraph_fonts(this.handle));
    }
    /** Number of glyphs no font could render, or -1 if unknown (call after layout). */
    unresolvedGlyphs() {
        return N().paragraph_unresolved_glyphs(this.handle);
    }
    /**
     * Outlines of the laid-out text, one path per unit. `unitStarts` are ascending UTF-16 offsets where each unit
     * begins. The paths are in the paragraph's coordinates and you own them.
     */
    unitPaths(unitStarts) {
        return Array.from(N().paragraph_unit_paths(this.handle, Uint32Array.from(unitStarts)), (h) => Path._wrap(h));
    }
    /** Outlines of line `lineNumber`. */
    getPath(lineNumber) {
        return Path._wrap(N().paragraph_get_path(this.handle, lineNumber));
    }
    /** Every glyph run with positions relative to the paragraph origin. Fonts are new objects you own. */
    visit(cb) {
        const runs = JSON.parse(N().paragraph_visit(this.handle));
        for (const r of runs) {
            const positions = [];
            for (let i = 0; i < r.positions.length; i += 2)
                positions.push([r.positions[i], r.positions[i + 1]]);
            cb(r.line, {
                line: r.line,
                font: new Font(null, 0, r.font),
                glyphs: r.glyphs,
                positions,
                utf16Starts: r.utf16Starts,
                origin: r.origin,
                advanceX: r.advanceX,
            });
        }
    }
}
function boxes(v) {
    const out = [];
    for (let i = 0; i < v.length; i += 5)
        out.push({ rect: new Rect(v[i], v[i + 1], v[i + 2], v[i + 3]), direction: v[i + 4] });
    return out;
}
export const textlayout = {
    FontCollection,
    TypefaceFontProvider,
    TextStyle,
    ParagraphStyle,
    StrutStyle,
    ParagraphBuilder,
    Paragraph,
    PlaceholderStyle,
    TextAlign,
    TextDirection,
    Decoration,
    DecorationStyle,
    PlaceholderAlignment,
    TextBaseline,
    RectHeightStyle,
    RectWidthStyle,
    TextHeightBehavior,
};
export { Paint };
//# sourceMappingURL=text.js.map