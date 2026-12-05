import { N } from "../native/runtime.js";
import { h, SkObject } from "./object.js";
/** A parsed SVG document (static SVG 1.1 / Tiny 1.2). */
class Dom extends SkObject {
    static fromBytes(bytes, fontMgr) {
        return new Dom(N().svg_dom_from_bytes(bytes, h(fontMgr)));
    }
    static fromString(text, fontMgr) {
        return Dom.fromBytes(new TextEncoder().encode(text), fontMgr);
    }
    setContainerSize([w, hh]) {
        N().svg_dom_set_container_size(this.handle, w, hh);
    }
    render(canvas) {
        N().svg_dom_render(this.handle, canvas.handle);
    }
    /** Intrinsic `[width, height]`, and the viewBox `[x, y, w, h]` if present. */
    intrinsicSize() {
        const v = N().svg_dom_intrinsic_size(this.handle);
        return { width: v[0], height: v[1], viewBox: v.length >= 6 ? [v[2], v[3], v[4], v[5]] : null };
    }
}
export const svg = { Dom };
//# sourceMappingURL=svg.js.map