// 2D physics: a world is simulated once (in Rust, with Rapier) and looked up by time, so any frame can be drawn
// on its own and every build gives the same result.
import { N } from "../native/runtime.js";
/** A simulated world. Look bodies up by time with `body()` or `all()`. */
export class PhysicsWorld {
    hz;
    steps;
    duration;
    #frames;
    #ids = new Map();
    count;
    contacts;
    /** @internal */
    constructor(def) {
        const ids = new Map();
        def.bodies.forEach((b, i) => {
            if (b.id)
                ids.set(b.id, i);
        });
        const index = (v) => {
            if (typeof v === 'number')
                return v;
            const i = ids.get(v);
            if (i === undefined)
                throw new RangeError(`physics: no body with id '${v}'`);
            return i;
        };
        const json = JSON.stringify({
            ...def,
            bodies: def.bodies.map(({ id: _id, ...b }) => b),
            joints: def.joints?.map((j) => ({ ...j, a: index(j.a), b: index(j.b) })),
        });
        const h = N().physics_simulate(json);
        try {
            const [hz, steps, count] = N().physics_info(h);
            this.hz = hz;
            this.steps = steps;
            this.count = count;
            this.duration = this.steps / this.hz;
            this.#frames = Float32Array.from(N().physics_frames(h));
            const raw = N().physics_contacts(h);
            const contacts = [];
            for (let i = 0; i < raw.length; i += 4)
                contacts.push({ time: raw[i] / hz, a: raw[i + 1], b: raw[i + 2], started: raw[i + 3] === 1 });
            this.contacts = contacts;
        }
        finally {
            N().object_delete(h);
        }
        for (const [k, v] of ids)
            this.#ids.set(k, v);
    }
    #index(body) {
        const i = typeof body === 'number' ? body : this.#ids.get(body);
        if (i === undefined || i < 0 || i >= this.count)
            throw new RangeError(`physics: no body '${body}'`);
        return i;
    }
    /** Where a body is at `timestamp`, interpolated between steps. Holds its last state after the simulation ends. */
    body(body, timestamp) {
        const i = this.#index(body);
        const s = Math.min(this.steps, Math.max(0, timestamp * this.hz));
        const s0 = Math.floor(s), s1 = Math.min(this.steps, s0 + 1), f = s - s0;
        const base0 = (s0 * this.count + i) * 3, base1 = (s1 * this.count + i) * 3;
        const fr = this.#frames;
        let da = fr[base1 + 2] - fr[base0 + 2];
        // Turn the short way between steps.
        if (da > Math.PI)
            da -= 2 * Math.PI;
        if (da < -Math.PI)
            da += 2 * Math.PI;
        return {
            x: fr[base0] + (fr[base1] - fr[base0]) * f,
            y: fr[base0 + 1] + (fr[base1 + 1] - fr[base0 + 1]) * f,
            angle: ((fr[base0 + 2] + da * f) * 180) / Math.PI,
        };
    }
    /** Every body's state at `timestamp`, in the order they were defined. */
    all(timestamp) {
        return Array.from({ length: this.count }, (_, i) => this.body(i, timestamp));
    }
    /** Contacts that started up to `timestamp`, optionally for one body. */
    contactsUntil(timestamp, body) {
        const i = body === undefined ? null : this.#index(body);
        return this.contacts.filter((c) => c.started && c.time <= timestamp && (i === null || c.a === i || c.b === i));
    }
}
const worlds = new Map();
/**
 * Simulates a 2D world once and caches it, so calling it from `render` every frame is cheap. Lengths are pixels,
 * gravity points down by default.
 *
 * ```ts
 * const world = physics({ bodies: [
 *   { type: 'fixed', shape: { kind: 'box', width: 800, height: 20 }, x: 400, y: 590 },
 *   { id: 'ball', shape: { kind: 'circle', radius: 20 }, x: 400, y: 0, restitution: 0.7 },
 * ] });
 * const { x, y } = world.body('ball', ctx.timestamp);
 * ```
 */
export function physics(def) {
    const key = JSON.stringify(def);
    let w = worlds.get(key);
    if (!w) {
        w = new PhysicsWorld(def);
        if (worlds.size > 32)
            worlds.delete(worlds.keys().next().value);
        worlds.set(key, w);
    }
    return w;
}
//# sourceMappingURL=simulation.js.map