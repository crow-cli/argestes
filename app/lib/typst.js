// typst.js — real Typst compilation in the browser via typst.ts (WASM).
// The compiler + renderer wasm are vendored under app/vendor (local-first).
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

// Compile Typst source to a single SVG (pages stacked vertically) and mount it.
export async function renderTypst(source, container) {
  init();
  const svg = await $typst.svg({ mainContent: source });
  container.innerHTML = svg;
  const el = container.querySelector("svg");
  if (el) { el.style.width = "100%"; el.style.height = "auto"; }
  return svg;
}
