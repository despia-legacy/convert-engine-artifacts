import { loadBinding, loadBindingSync, runtime } from '#loader';
import { hasBinding, N, setBinding } from "./native/runtime.js";
let initPromise = null;
/** Initializes Skiamovin. Required in the browser; on Node it loads the addon and registers codecs. */
export function init(options = {}) {
    if (!initPromise) {
        initPromise = (async () => {
            if (!hasBinding())
                setBinding(await loadBinding(options));
            if (options.registerNativeCodecs !== false && runtime === 'node') {
                const media = await import("./media/index.js");
                media.registerNativeCodecs();
            }
        })();
    }
    return initPromise;
}
// On Node the addon loads synchronously, so the Skia API works even before `init()`.
if (runtime === 'node' && !hasBinding()) {
    try {
        setBinding(loadBindingSync());
    }
    catch {
        /* reported on first use / init() */
    }
}
export function isInitialized() {
    return hasBinding();
}
/** Versions and runtime details. */
export function version() {
    return { skiamovin: '0.1.0', skia: N().skia_version(), runtime: N().runtime, platform: N().platform_info() };
}
/** Number of live native objects on this thread (useful for leak checks). */
export function liveObjectCount() {
    return N().object_count();
}
export { Color, Color4f, parseCssColor, toColor4f, toColorInt } from "./core/color.js";
export * from "./core/enums.js";
export * from "./core/errors.js";
export { M44, Matrix, Rect, RRect } from "./core/geometry.js";
export { Budgeted, DirectContext, gpu } from "./core/gpu.js";
export { SkObject } from "./core/object.js";
export { Blender, blenders, Canvas, Codec, ColorFilter, ContourMeasure, ContourMeasureIter, CubicResampler, colorFilters, Image, ImageFilter, ImageInfo, imageFilters, images, MaskFilter, maskFilters, Paint, Path, PathEffect, PathMorph, PdfDocument, Picture, PictureRecorder, pathEffects, pdf, RuntimeEffect, SamplingOptions, Shader, Surface, shaders, surfaces, } from "./core/skia.js";
export { svg } from "./core/svg.js";
export { Font, FontMgr, FontStyle, TextBlob, Typeface, tag, textlayout } from "./core/text.js";
//# sourceMappingURL=index.js.map