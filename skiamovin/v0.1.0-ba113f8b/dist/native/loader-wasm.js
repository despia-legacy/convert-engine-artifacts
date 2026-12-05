var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
import { createWasmBinding } from "./wasm.js";
export const runtime = 'wasm';
let pending = null;
export function loadBindingSync() {
    throw new Error('Skiamovin (web): call `await init()` before using the API.');
}
export function loadBinding(options = {}) {
    if (!pending) {
        pending = (async () => {
            const glueUrl = new URL('../../wasm/skiamovin.js', import.meta.url);
            const factory = (await import(__rewriteRelativeImportExtension(/* @vite-ignore */ glueUrl.href))).default;
            const wasmUrl = options.wasmUrl
                ? String(options.wasmUrl)
                : new URL('../../wasm/skiamovin.wasm', import.meta.url).href;
            const mod = await factory({ locateFile: (p) => (p.endsWith('.wasm') ? wasmUrl : p) });
            return createWasmBinding(mod);
        })();
    }
    return pending;
}
export function nativeCodecs() {
    return null;
}
//# sourceMappingURL=loader-wasm.js.map