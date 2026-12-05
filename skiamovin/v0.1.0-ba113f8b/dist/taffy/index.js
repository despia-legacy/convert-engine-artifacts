// Flexbox, Grid and Block layout with Taffy.
import { loadBindingSync, runtime } from '#loader';
import { LayoutError } from "../core/errors.js";
import { SkObject } from "../core/object.js";
import { hasBinding, N, setBinding } from "../native/runtime.js";
if (runtime === 'node' && !hasBinding()) {
    try {
        setBinding(loadBindingSync());
    }
    catch {
        /* reported on first use */
    }
}
function availCode(a) {
    return a === 'min-content' ? -1 : a === 'max-content' ? -2 : a;
}
function availFromCode(v) {
    return v === -1 ? 'min-content' : v === -2 ? 'max-content' : v;
}
/** Serializes a style as JSON for the native layout engine. */
export function styleJson(style) {
    return style ? JSON.stringify(style) : '';
}
/** A tree of layout nodes. Mirrors `taffy::TaffyTree`. */
export class TaffyTree extends SkObject {
    #contexts = new Map();
    #styles = new Map();
    constructor() {
        super(N().taffy_tree_new());
    }
    #call(fn) {
        try {
            return fn();
        }
        catch (e) {
            throw e instanceof LayoutError ? e : new LayoutError(e.message);
        }
    }
    enableRounding() {
        N().taffy_enable_rounding(this.handle, true);
    }
    disableRounding() {
        N().taffy_enable_rounding(this.handle, false);
    }
    newLeaf(style = {}) {
        const id = this.#call(() => N().taffy_new_leaf(this.handle, styleJson(style)));
        this.#styles.set(id, style);
        return id;
    }
    newLeafWithContext(style, context) {
        const id = this.newLeaf(style);
        this.setNodeContext(id, context);
        return id;
    }
    newWithChildren(style, children) {
        const id = this.#call(() => N().taffy_new_with_children(this.handle, styleJson(style), new Uint32Array(children)));
        this.#styles.set(id, style);
        return id;
    }
    addChild(parent, child) {
        this.#call(() => N().taffy_add_child(this.handle, parent, child));
    }
    insertChildAtIndex(parent, index, child) {
        this.#call(() => N().taffy_insert_child_at_index(this.handle, parent, index, child));
    }
    setChildren(parent, children) {
        this.#call(() => N().taffy_set_children(this.handle, parent, new Uint32Array(children)));
    }
    removeChild(parent, child) {
        this.#call(() => N().taffy_remove_child(this.handle, parent, child));
    }
    removeChildAtIndex(parent, index) {
        return this.#call(() => N().taffy_remove_child_at_index(this.handle, parent, index));
    }
    replaceChildAtIndex(parent, index, child) {
        return this.#call(() => N().taffy_replace_child_at_index(this.handle, parent, index, child));
    }
    children(parent) {
        return [...this.#call(() => N().taffy_children(this.handle, parent))];
    }
    childCount(parent) {
        return this.#call(() => N().taffy_child_count(this.handle, parent));
    }
    parent(child) {
        return this.#call(() => N().taffy_parent(this.handle, child)) || null;
    }
    remove(node) {
        this.#call(() => N().taffy_remove(this.handle, node));
        this.#contexts.delete(node);
        this.#styles.delete(node);
    }
    clear() {
        this.#call(() => N().taffy_clear(this.handle));
        this.#contexts.clear();
        this.#styles.clear();
    }
    setStyle(node, style) {
        this.#call(() => N().taffy_set_style(this.handle, node, styleJson(style)));
        this.#styles.set(node, style);
    }
    style(node) {
        return this.#styles.get(node) ?? {};
    }
    setNodeContext(node, context) {
        if (context === null || context === undefined) {
            this.#contexts.delete(node);
            this.#call(() => N().taffy_set_node_context(this.handle, node, 0, 0, 0, 0));
        }
        else {
            this.#contexts.set(node, context);
            this.#call(() => N().taffy_set_node_context(this.handle, node, 1, 0, 0, 0));
        }
    }
    getNodeContext(node) {
        return this.#contexts.get(node) ?? null;
    }
    /** @internal measure a leaf with a native paragraph (scene layer) */
    _setParagraphContext(node, paragraphHandle) {
        this.#call(() => N().taffy_set_node_context(this.handle, node, 2, paragraphHandle, 0, 0));
    }
    /** @internal measure a leaf with a fixed intrinsic size, preserving aspect ratio */
    _setIntrinsicContext(node, width, height) {
        this.#call(() => N().taffy_set_node_context(this.handle, node, 3, 0, width, height));
    }
    markDirty(node) {
        this.#call(() => N().taffy_mark_dirty(this.handle, node));
    }
    dirty(node) {
        return this.#call(() => N().taffy_dirty(this.handle, node));
    }
    computeLayout(node, available = { width: 'max-content', height: 'max-content' }) {
        this.#call(() => N().taffy_compute_layout(this.handle, node, availCode(available.width), availCode(available.height)));
    }
    computeLayoutWithMeasure(node, available, measure) {
        const out = new Float64Array(2);
        this.#call(() => N().taffy_compute_layout_with_measure(this.handle, node, availCode(available.width), availCode(available.height), (id, kw, kh, aw, ah) => {
            const r = measure({ width: Number.isNaN(kw) ? null : kw, height: Number.isNaN(kh) ? null : kh }, { width: availFromCode(aw), height: availFromCode(ah) }, id, this.#contexts.get(id) ?? null, this.#styles.get(id) ?? {});
            out[0] = r.width;
            out[1] = r.height;
            return out;
        }));
    }
    layout(node) {
        const v = this.#call(() => N().taffy_layout(this.handle, node));
        const e = (i) => ({ left: v[i], right: v[i + 1], top: v[i + 2], bottom: v[i + 3] });
        return {
            order: v[0],
            location: { x: v[1], y: v[2] },
            size: { width: v[3], height: v[4] },
            contentSize: { width: v[5], height: v[6] },
            scrollbarSize: { width: v[7], height: v[8] },
            border: e(9),
            padding: e(13),
            margin: e(17),
        };
    }
    /** Absolute boxes for a whole subtree in one call: Map<node, {x, y, width, height}>. */
    layoutTree(root) {
        const v = this.#call(() => N().taffy_layout_tree(this.handle, root));
        const out = new Map();
        for (let i = 0; i < v.length; i += 5)
            out.set(v[i], { x: v[i + 1], y: v[i + 2], width: v[i + 3], height: v[i + 4] });
        return out;
    }
    printTree(node) {
        console.log(N().taffy_print_tree(this.handle, node));
    }
    /** Debug dump as a string. */
    treeToString(node) {
        return N().taffy_print_tree(this.handle, node);
    }
}
//# sourceMappingURL=index.js.map