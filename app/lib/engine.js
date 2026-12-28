// engine.js — loads the argestes-core WASM binary (CID verification + local
// BM25 search index). The module is vendored under app/engine so the page needs
// no server: the wasm file sits next to its JS glue.
let modPromise = null;

export function engine() {
  if (!modPromise) {
    modPromise = (async () => {
      const mod = await import("../engine/argestes_core.js");
      await mod.default({ module_or_path: new URL("../engine/argestes_core_bg.wasm", import.meta.url) });
      return mod;
    })();
  }
  return modPromise;
}
