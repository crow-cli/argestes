// html-render.js — Typst → HTML in the browser (semantic HTML + MathML) via
// typst-wasm 1.0.0 (the Typst 0.15 compiler as a WASM component). Vendored
// under app/vendor/typst-wasm (local-first) with a one-line host-clock patch.
// typst.ts — the SVG renderer in typst.js — cannot serialize HTML (upstream
// PR #894 is still open), so the two renderers live side by side.
import { createTypstCompiler } from "../vendor/typst-wasm/index.js";

const BASE = new URL("../vendor/typst-wasm/", import.meta.url).href;

// Typst's default faces; the engine ships no fonts, so feed it what the
// manuscripts ask for (New Computer Modern + math, Libertinus, mono).
const FONTS = [
  "NewCM10-Regular.otf", "NewCM10-Bold.otf", "NewCM10-Italic.otf", "NewCM10-BoldItalic.otf",
  "NewCMMath-Regular.otf",
  "LibertinusSerif-Regular.otf", "LibertinusSerif-Bold.otf",
  "LibertinusSerif-Italic.otf", "LibertinusSerif-BoldItalic.otf",
  "DejaVuSansMono.ttf", "DejaVuSansMono-Bold.ttf",
];

// The wasm engine runs through JSPI (WebAssembly.Suspending/promising, Chrome
// 137+). A worker backend exists but needs SharedArrayBuffer + cross-origin
// isolation; not wired here.
export function htmlExportSupported() {
  return typeof WebAssembly !== "undefined"
    && typeof WebAssembly.Suspending === "function"
    && typeof WebAssembly.promising === "function";
}

let compilerP = null;
function getCompiler() {
  if (!compilerP) {
    compilerP = (async () => {
      const compiler = await createTypstCompiler({
        backend: "auto",
        coreModules: {
          "engine.core.wasm": WebAssembly.compileStreaming(fetch(BASE + "engine/engine.core.wasm")),
          "engine.core2.wasm": WebAssembly.compileStreaming(fetch(BASE + "engine/engine.core2.wasm")),
          "engine.core3.wasm": WebAssembly.compileStreaming(fetch(BASE + "engine/engine.core3.wasm")),
        },
      });
      await compiler.addFonts(...FONTS.map(async (f) =>
        new Uint8Array(await (await fetch(BASE + "fonts/" + f)).arrayBuffer())));
      return compiler;
    })().catch((e) => { compilerP = null; throw e; });
  }
  return compilerP;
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

// One compiler instance → serialize compiles (it holds one virtual filesystem).
let queue = Promise.resolve();
function serialized(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

const cache = new Map();          // key@version → { html, diagnostics }
const CACHE_MAX = 24;

// Compile Typst source to an HTML document (semantic HTML + MathML).
// opts.files:   { "relative/path": Uint8Array } — assets mounted in the VFS.
// opts.key:     stable paper id (per-paper virtual root).
// opts.version: content version (e.g. record cid) enabling the result cache.
// Returns { html, diagnostics }. A compile failure throws an Error carrying
// `.diagnostics`.
export async function compileHtml(source, opts = {}) {
  const files = Object.entries(opts.files || {}).map(([n, b]) => [safePath(n), b]);
  const cacheKey = opts.version ? `${opts.key || "paper"}@${opts.version}` : null;
  if (cacheKey && cache.has(cacheKey)) return cache.get(cacheKey);
  const res = await serialized(async () => {
    const compiler = await getCompiler();
    const root = `p/${safeKey(opts.key)}`;
    const main = `${root}/main.typ`;
    const added = [];
    try {
      for (const [name, bytes] of files) {
        const path = `${root}/${name}`;
        await compiler.addFile(path, bytes);
        added.push(path);
      }
      await compiler.addSource(main, source);
      let result;
      try {
        result = await compiler.compile({ main, format: "html", inputs: opts.inputs });
      } catch (e) {
        if (e && Array.isArray(e.diagnostics)) {
          const err = new Error("Typst HTML export failed");
          err.diagnostics = e.diagnostics;
          throw err;
        }
        throw e;
      }
      return { html: result.output, diagnostics: result.diagnostics || [] };
    } finally {
      for (const path of [main, ...added]) { try { await compiler.removeFile(path); } catch (_) {} }
    }
  });
  if (cacheKey) {
    cache.set(cacheKey, res);
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  }
  return res;
}

// Typst's HTML export is a full document: <style> (MathML/table alignment) +
// <body>. Render it into a shadow root so its CSS — and our reader styles —
// stay inside the paper and never leak into the app chrome. CSS custom
// properties (--ink, --serif, …) cross the shadow boundary from the host.
const READER_CSS = `
@font-face { font-family: "NewCMMath"; src: url("${BASE}fonts/NewCMMath-Regular.otf") format("opentype"); font-display: swap; }
:host { display: block; }
.typst-html { max-width: 46rem; margin: 0 auto; color: var(--ink); font-family: var(--serif); line-height: 1.6; }
.typst-html h1 { font-size: 1.65rem; line-height: 1.2; margin: 0 0 1.1rem; }
.typst-html h2 { font-size: 1.3rem; margin: 1.6rem 0 0.5rem; }
.typst-html h3 { font-size: 1.1rem; margin: 1.3rem 0 0.4rem; }
.typst-html p { margin: 0.7rem 0; }
.typst-html a { color: var(--accent); }
.typst-html img { max-width: 100%; height: auto; }
.typst-html figure { margin: 1.4rem 0; }
.typst-html figcaption { color: var(--muted); font-size: 0.88rem; }
.typst-html pre { background: var(--accent-soft); padding: 0.75rem 0.9rem; border-radius: 6px; overflow-x: auto; font-size: 0.85rem; }
.typst-html code { font-family: var(--mono); font-size: 0.88em; }
.typst-html pre code { background: none; padding: 0; }
.typst-html table { border-collapse: collapse; margin: 1rem 0; font-size: 0.92rem; }
.typst-html th, .typst-html td { border: 1px solid var(--line); padding: 0.3rem 0.55rem; }
.typst-html th { background: var(--accent-soft); }
.typst-html blockquote { border-left: 3px solid var(--line); margin: 1rem 0; padding-left: 0.9rem; color: var(--muted); }
.typst-html math { font-family: "NewCMMath", math; font-size: 1.08em; }
.typst-html math[display="block"] { display: block; margin: 0.9em 0; overflow-x: auto; overflow-y: hidden; }
`;

export function mountHtml(container, html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const typstCss = [...doc.head.querySelectorAll("style")].map(s => s.textContent).join("\n");
  const root = container.shadowRoot || container.attachShadow({ mode: "open" });
  root.innerHTML = `<style>${READER_CSS}
${typstCss}</style><article class="typst-html">${doc.body.innerHTML}</article>`;
  return root;
}
