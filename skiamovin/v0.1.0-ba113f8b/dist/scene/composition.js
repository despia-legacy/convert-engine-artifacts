var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
/** A video described as a pure function of time. */
export class Composition {
    width;
    height;
    frameRate;
    background;
    colorSpace;
    fonts;
    textRendering;
    motionBlur;
    events;
    defaultProps;
    render;
    #duration;
    #options;
    constructor(options) {
        if (!(options.width > 0 && options.height > 0))
            throw new RangeError('Composition: width and height must be positive');
        if (!(options.frameRate > 0))
            throw new RangeError('Composition: frameRate must be positive');
        this.width = options.width;
        this.height = options.height;
        this.frameRate = options.frameRate;
        this.background = options.background;
        this.colorSpace = options.colorSpace;
        this.fonts = options.fonts ?? [];
        this.textRendering = options.textRendering ?? 'outlines';
        this.motionBlur = options.motionBlur;
        this.events = Object.freeze({ ...(options.events ?? {}) });
        this.defaultProps = (options.defaultProps ?? {});
        this.render = options.render;
        this.#duration = options.duration;
        this.#options = options;
    }
    /**
     * The same composition at another size, laid out again rather than scaled: one composition can be rendered as
     * 16:9, 9:16 and 1:1. Lay it out with percentages and flexbox so it adapts; `ctx.width` and `ctx.height` give
     * the size.
     */
    withSize(width, height) {
        return new Composition({ ...this.#options, width, height });
    }
    /** The same composition with other options, such as `events` or `defaultProps`. */
    with(options) {
        return new Composition({ ...this.#options, ...options });
    }
    /** Resolves the duration in seconds for the given props. */
    async computeDuration(props) {
        const d = this.#duration;
        const v = typeof d === 'function' ? await d({ ...this.defaultProps, ...props }) : d;
        if (!(v > 0) || !Number.isFinite(v))
            throw new RangeError(`Composition: invalid duration ${v}`);
        return v;
    }
}
/** A reference to a composition by module, for multi-worker rendering. */
export class CompositionModule {
    url;
    exportName;
    constructor(url, exportName = 'default') {
        this.url = String(url);
        this.exportName = exportName;
    }
    async load() {
        const mod = await import(__rewriteRelativeImportExtension(/* @vite-ignore */ this.url));
        const c = mod[this.exportName];
        if (!(c instanceof Composition))
            throw new TypeError(`${this.url} does not export a Composition as '${this.exportName}'`);
        return c;
    }
}
//# sourceMappingURL=composition.js.map