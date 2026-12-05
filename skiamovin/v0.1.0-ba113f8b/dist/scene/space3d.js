// Flat things (cards, images, text) placed in 3D space and seen through one perspective camera, drawn back to front.
import { box } from "./nodes.js";
function mul(a, b) {
    const out = new Array(16).fill(0);
    for (let r = 0; r < 4; r++)
        for (let c = 0; c < 4; c++) {
            let s = 0;
            for (let k = 0; k < 4; k++)
                s += a[r * 4 + k] * b[k * 4 + c];
            out[r * 4 + c] = s;
        }
    return out;
}
const translate = (x, y, z) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
const scale = (s) => [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1];
function rotateX(deg) {
    const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
    return [1, 0, 0, 0, 0, c, -s, 0, 0, s, c, 0, 0, 0, 0, 1];
}
function rotateY(deg) {
    const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
    return [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, 0, 0, 0, 1];
}
function rotateZ(deg) {
    const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
    return [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}
function apply(m, [x, y, z]) {
    return [0, 1, 2, 3].map((r) => m[r * 4] * x + m[r * 4 + 1] * y + m[r * 4 + 2] * z + m[r * 4 + 3]);
}
/** Camera tilt presets in degrees, from film language: how far the camera looks down (positive) or up. */
export const cameraAngles = Object.freeze({ overhead: 80, high: 25, eyeLevel: 0, low: -20, undershot: -55 });
/**
 * World to camera space (`eye`, looking down +z, depth in pixels) and camera to screen (`project`, divide by the
 * last row). @internal
 */
export function cameraTransform(viewport, camera) {
    const fov = camera.fov ?? 40;
    const focal = viewport.height / 2 / Math.tan((fov * Math.PI) / 360);
    const distance = camera.distance ?? focal;
    const [tx, ty, tz] = camera.target ?? [0, 0, 0];
    // World to camera: move the target to the origin, turn the world against the camera, then push it back.
    const view = mul(translate(0, 0, -distance), mul(rotateZ(-(camera.roll ?? 0)), mul(rotateX(-(camera.tilt ?? 0)), mul(rotateY(-(camera.pan ?? 0)), translate(-tx, -ty, -tz)))));
    const flip = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1];
    // Perspective onto the screen, centered, with depth = focal at true size.
    // The third row only has to keep the matrix invertible (it doesn't affect the 2D result): if it equalled the last
    // row, Skia couldn't map layers back through the matrix, and anything drawn in a layer (opacity, blur, grades,
    // effects) would vanish.
    const project = [focal, 0, viewport.width / 2, 0, 0, focal, viewport.height / 2, 0, 0, 0, 0, 1, 0, 0, 1, 0];
    return { eye: mul(flip, view), project };
}
/** Model matrix: scale, then rotate X, Y, Z, then move. @internal */
export function placement(p) {
    return mul(translate(p.x ?? 0, p.y ?? 0, p.z ?? 0), mul(rotateZ(p.rotateZ ?? 0), mul(rotateY(p.rotateY ?? 0), mul(rotateX(p.rotateX ?? 0), scale(p.scale ?? 1)))));
}
export { mul as multiply44 };
/**
 * A 3D space seen through a perspective camera. Each item is a node (sized with a fixed `size`) placed by its center
 * and rotations. Items are drawn back to front, keeping their order when they're at the same depth.
 *
 * ```ts
 * space3d({ width: 1920, height: 1080 }, { tilt: cameraAngles.high, pan: t * 20 }, [
 *   { node: card, rotateY: t * 180, backface: 'hidden' },
 * ])
 * ```
 */
export function space3d(viewport, camera, items, style = {}) {
    const { width, height } = viewport;
    const { eye: view, project } = cameraTransform(viewport, camera);
    const placed = items.map((it, index) => {
        const size = it.node.style.size;
        const w = typeof size === 'object' && typeof size.width === 'number' ? size.width : 0;
        const h = typeof size === 'object' && typeof size.height === 'number' ? size.height : 0;
        const model = mul(translate(it.x ?? 0, it.y ?? 0, it.z ?? 0), mul(rotateZ(it.rotateZ ?? 0), mul(rotateY(it.rotateY ?? 0), mul(rotateX(it.rotateX ?? 0), mul(scale(it.scale ?? 1), translate(-w / 2, -h / 2, 0))))));
        const eye = mul(view, model);
        const center = apply(eye, [w / 2, h / 2, 0]);
        const normal = apply(eye, [w / 2, h / 2, 1]);
        // Camera space after the flip looks down +z; the node faces the camera when its normal points back at it.
        const facing = normal[2] - center[2] < 0;
        return { it, index, eye, depth: center[2], facing };
    });
    const children = [];
    for (const p of placed.filter((p) => p.depth > 1).sort((a, b) => b.depth - a.depth || a.index - b.index)) {
        if (p.it.backface === 'hidden' && !p.facing)
            continue;
        // Divide by depth through the matrix's last row, as Skia's M44 does for perspective.
        const m = mul(project, p.eye);
        const node = {
            ...p.it.node,
            style: { ...p.it.node.style, position: 'absolute', inset: { left: 0, top: 0 } },
        };
        const placedNode = box({ position: 'absolute', inset: { left: 0, top: 0 }, transformOrigin: [0, 0], transform: { matrix: m } }, [node]);
        // Blur on screen grows with distance from the focus plane. It's applied after projection, in screen space,
        // because image filters don't follow a perspective transform.
        const blur = camera.focus === undefined ? 0 : ((camera.aperture ?? 20) * Math.abs(p.depth - camera.focus)) / p.depth;
        children.push(blur > 0.25
            ? box({ position: 'absolute', inset: { left: 0, top: 0 }, size: { width, height }, blur }, [placedNode])
            : placedNode);
    }
    return box({ size: { width, height }, ...style }, children);
}
//# sourceMappingURL=space3d.js.map