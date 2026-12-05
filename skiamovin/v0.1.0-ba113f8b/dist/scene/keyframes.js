// Keyframe curves with Bézier handles, reusable actions placed as strips (Blender's NLA), and shape keys.
/** Handles for each key, as offsets in time and value. */
function handles(keys) {
    return keys.map((k, i) => {
        const prev = keys[i - 1], next = keys[i + 1];
        const mode = k.handle ?? 'auto';
        if (mode === 'free')
            return { in: [...(k.in ?? [0, 0])], out: [...(k.out ?? [0, 0])] };
        let slope = 0;
        if (prev && next)
            slope = (next.value - prev.value) / (next.time - prev.time);
        // Clamped keys stay flat at a peak or valley, so the curve doesn't overshoot them.
        if (mode === 'clamped' && prev && next && (k.value - prev.value) * (next.value - k.value) <= 0)
            slope = 0;
        const before = prev ? (k.time - prev.time) / 3 : 0;
        const after = next ? (next.time - k.time) / 3 : 0;
        return { in: [-before, -slope * before], out: [after, slope * after] };
    });
}
/**
 * The value of a keyframe curve at `t`, like an animation curve in Blender or After Effects: cubic Bézier segments
 * between keys, shaped by each key's handles. Holds the first and last values outside the keys.
 */
export function curve(keys, t) {
    if (keys.length === 0)
        return 0;
    if (t <= keys[0].time)
        return keys[0].value;
    const last = keys[keys.length - 1];
    if (t >= last.time)
        return last.value;
    let i = 0;
    while (keys[i + 1].time <= t)
        i++;
    const a = keys[i], b = keys[i + 1];
    const mode = a.handle ?? 'auto';
    if (mode === 'constant')
        return a.value;
    if (mode === 'linear')
        return a.value + ((b.value - a.value) * (t - a.time)) / (b.time - a.time);
    const h = handles(keys);
    // Handles can't reach past the neighboring key, so time stays increasing along the segment.
    const span = b.time - a.time;
    const x1 = a.time + Math.min(Math.max(h[i].out[0], 0), span);
    const x2 = b.time + Math.max(Math.min(h[i + 1].in[0], 0), -span);
    const y1 = a.value + h[i].out[1], y2 = b.value + h[i + 1].in[1];
    const bez = (p0, p1, p2, p3, u) => (1 - u) ** 3 * p0 + 3 * (1 - u) ** 2 * u * p1 + 3 * (1 - u) * u * u * p2 + u ** 3 * p3;
    let lo = 0, hi = 1;
    for (let k = 0; k < 40; k++) {
        const mid = (lo + hi) / 2;
        if (bez(a.time, x1, x2, b.time, mid) < t)
            lo = mid;
        else
            hi = mid;
    }
    return bez(a.value, y1, y2, b.value, (lo + hi) / 2);
}
/**
 * Values at `t` from actions placed as strips on a timeline, as Blender's NLA editor does. Later strips are on top:
 * each blends over what's below it by its influence and fades.
 */
export function strips(list, t, base = {}) {
    const out = { ...base };
    for (const s of list) {
        const speed = s.speed ?? 1;
        const length = (s.action.duration * (s.repeat ?? 1)) / speed;
        const local = t - s.start;
        if (local < 0 || local > length)
            continue;
        let w = s.influence ?? 1;
        if (s.blendIn)
            w *= Math.min(1, local / s.blendIn);
        if (s.blendOut)
            w *= Math.min(1, (length - local) / s.blendOut);
        const at = local * speed;
        const inner = at >= s.action.duration * (s.repeat ?? 1) ? s.action.duration : at % s.action.duration;
        for (const [k, v] of Object.entries(s.action.values(inner))) {
            const below = out[k] ?? 0;
            out[k] = s.mode === 'add' ? below + v * w : below + (v - below) * w;
        }
    }
    return out;
}
/**
 * Shape keys: blends SVG path data between a base shape and named target shapes by weight. The targets must have
 * the same commands as the base, with different numbers.
 */
export function shapeKeys(base, keys, weights) {
    const num = /-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;
    const nums = (d) => Array.from(d.matchAll(num), (m) => Number(m[0]));
    const skeleton = (d) => d
        .replace(num, '#')
        .replace(/[\s,]+/g, ' ')
        .trim();
    const values = nums(base);
    const out = values.slice();
    for (const [name, w] of Object.entries(weights)) {
        const d = keys[name];
        if (d === undefined)
            throw new RangeError(`shapeKeys: no key '${name}'`);
        if (skeleton(d) !== skeleton(base))
            throw new RangeError(`shapeKeys: '${name}' doesn't have the same commands as the base`);
        nums(d).forEach((v, i) => {
            out[i] += (v - values[i]) * w;
        });
    }
    let i = 0;
    return base.replace(num, () => String(Math.round(out[i++] * 1000) / 1000));
}
//# sourceMappingURL=keyframes.js.map