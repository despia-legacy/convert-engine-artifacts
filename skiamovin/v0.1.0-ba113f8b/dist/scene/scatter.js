import { random } from "./animation.js";
import { alongPath } from "./paths.js";
/**
 * Positions for `count` copies, the same for the same seed:
 *
 * ```ts
 * scatter(40, { area: { width: 1920, height: 1080 }, spacing: 80, seed: 'stars' }).map((p) =>
 *   box({ position: 'absolute', inset: { left: p.x, top: p.y }, size: 4 + p.random * 8, ... }))
 * ```
 */
export function scatter(count, options) {
    const seed = options.seed ?? 1;
    const out = [];
    const n = Math.max(0, Math.floor(count));
    if ('path' in options) {
        for (let i = 0; i < n; i++) {
            const p = alongPath(options.path, n === 1 ? 0 : i / (n - 1));
            out.push({ x: p.x, y: p.y, angle: p.angle, index: i, random: random(`${seed}:r:${i}`) });
        }
        return out;
    }
    if ('grid' in options) {
        const { x = 0, y = 0, width, height, columns } = options.grid;
        const rows = Math.max(1, Math.ceil(n / columns));
        for (let i = 0; i < n; i++) {
            const c = i % columns, r = Math.floor(i / columns);
            out.push({
                x: x + ((c + 0.5) * width) / columns,
                y: y + ((r + 0.5) * height) / rows,
                angle: random(`${seed}:a:${i}`) * 360,
                index: i,
                random: random(`${seed}:r:${i}`),
            });
        }
        return out;
    }
    const { x = 0, y = 0, width, height } = options.area;
    const spacing = options.spacing ?? 0;
    // Best of several seeded candidates: the one farthest from the points so far, which spreads points evenly.
    for (let i = 0; i < n; i++) {
        let best = { x: 0, y: 0 }, bestD = -1;
        for (let k = 0; k < (spacing > 0 ? 12 : 1); k++) {
            const c = { x: x + random(`${seed}:x:${i}:${k}`) * width, y: y + random(`${seed}:y:${i}:${k}`) * height };
            let d = Infinity;
            for (const p of out)
                d = Math.min(d, Math.hypot(p.x - c.x, p.y - c.y));
            if (d >= spacing) {
                best = c;
                break;
            }
            if (d > bestD) {
                bestD = d;
                best = c;
            }
        }
        out.push({ ...best, angle: random(`${seed}:a:${i}`) * 360, index: i, random: random(`${seed}:r:${i}`) });
    }
    return out;
}
/** The rotation in degrees that points something at `from` toward `to`, for `transform: { rotate }`. */
export function lookAt(from, to) {
    return (Math.atan2(to[1] - from[1], to[0] - from[0]) * 180) / Math.PI;
}
/**
 * Two-bone inverse kinematics, for arms and legs in a 2D rig: where the middle joint goes so a chain of two bones
 * from `root` reaches `target` (or points at it when it's too far). `bend` 1 or -1 picks which way the joint bends.
 * Angles are in degrees: `upper` is the first bone's rotation, `lower` the second bone's rotation relative to it.
 */
export function ik2(root, target, lengths, bend = 1) {
    const [a, b] = lengths;
    const dx = target[0] - root[0], dy = target[1] - root[1];
    const d = Math.min(a + b - 1e-9, Math.max(Math.abs(a - b) + 1e-9, Math.hypot(dx, dy)));
    const base = Math.atan2(dy, dx);
    // Law of cosines for the angle at the root and at the joint.
    const atRoot = Math.acos(Math.min(1, Math.max(-1, (a * a + d * d - b * b) / (2 * a * d || 1))));
    const atJoint = Math.acos(Math.min(1, Math.max(-1, (a * a + b * b - d * d) / (2 * a * b || 1))));
    const upper = base - bend * atRoot;
    const lower = bend * (Math.PI - atJoint);
    const joint = [root[0] + a * Math.cos(upper), root[1] + a * Math.sin(upper)];
    const end = [joint[0] + b * Math.cos(upper + lower), joint[1] + b * Math.sin(upper + lower)];
    const deg = 180 / Math.PI;
    return { upper: upper * deg, lower: lower * deg, joint, end };
}
//# sourceMappingURL=scatter.js.map