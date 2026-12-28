// typst.js — real Typst compilation in the browser via typst.ts (WASM).
// The compiler + renderer wasm are vendored under app/vendor (local-first).
//
// Binary assets (figures, data tables, included .typ files) live as atproto
// blobs referenced from the paper record. They are mounted into the compiler's
// virtual filesystem with mapShadow() under a per-paper root, so ordinary
// `#image("figures/x.png")`, `#read("data/x.csv")` and `#include("ch.typ")`
// calls resolve exactly as they would in a local typst project.
import { $typst } from "https://esm.sh/@myriaddreamin/typst.ts@0.7.0";

let inited = false;
function init() {
  if (inited) return;
  $typst.setCompilerInitOptions({
    getModule: () => new URL("../vendor/typst_ts_web_compiler_bg.wasm", import.meta.url).href,
  });
  $typst.setRendererInitOptions({
    getModule: () => new URL("../vendor/typst_ts_renderer_bg.wasm", import.meta.url).href,
  });
  inited = true;
}

// Relative path inside the manuscript root; reject anything that could escape it.
function safePath(name) {
  const parts = String(name).replace(/\\/g, "/").split("/").filter(p => p && p !== ".");
  if (!parts.length || parts.some(p => p === "..")) throw new Error(`unsafe asset path: ${name}`);
  return parts.join("/");
}
function safeKey(key) {
  return String(key || "paper").replace(/[^A-Za-z0-9._-]+/g, "-").slice(-100) || "paper";
}

// Compile Typst source to a single SVG (pages stacked vertically) and mount it.
// opts.files: { "relative/path": Uint8Array } — assets exposed to the source.
// opts.key:   stable paper id; gives each paper its own virtual root so two
//             papers with the same asset filename never collide.
export async function renderTypst(source, container, opts = {}) {
  init();
  const entries = Object.entries(opts.files || {}).map(([name, bytes]) => [safePath(name), bytes]);
  let svg;
  if (!entries.length) {
    svg = await $typst.svg({ mainContent: source });
  } else {
    const root = `/paper/${safeKey(opts.key)}`;
    const main = `${root}/main.typ`;
    await $typst.addSource(main, source);
    for (const [name, bytes] of entries) await $typst.mapShadow(`${root}/${name}`, bytes);
    try {
      svg = await $typst.svg({ mainFilePath: main, root });
    } finally {
      for (const [name] of entries) { try { await $typst.unmapShadow(`${root}/${name}`); } catch (_) {} }
      try { await $typst.unmapShadow(main); } catch (_) {}
    }
  }
  container.innerHTML = svg;
  const el = container.querySelector("svg");
  if (el) { el.style.width = "100%"; el.style.height = "auto"; }
  return svg;
}
