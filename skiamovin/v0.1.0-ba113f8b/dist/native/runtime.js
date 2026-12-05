let binding = null;
/** The active native binding. Throws if `init()` hasn't completed (web). */
export function N() {
    if (!binding) {
        throw new Error('Skiamovin is not initialized. Call `await init()` from "skiamovin" first.');
    }
    return binding;
}
export function setBinding(b) {
    binding = b;
}
export function hasBinding() {
    return binding !== null;
}
//# sourceMappingURL=runtime.js.map