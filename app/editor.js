// editor.js — the browser authoring surface: #/new and #/edit/<did>/<rkey>.
//
// No server state. The draft record and asset blobs live on the author's PDS;
// IndexedDB keeps the local ergonomics (open tabs, unsaved text); the preview
// is Typst compiled to HTML in this tab (typst-wasm) from the in-memory VFS of
// the record's assets. Drafts are public records on the PDS — the UI says so.
import { getSession } from "./lib/pds.js";
import { compileHtml, mountHtml, htmlExportSupported } from "./lib/html-render.js";
import * as store from "./lib/store.js";
import { createEditor } from "./lib/editor-cm.js";
import * as drafts from "./lib/draft.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fmtSize = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : n >= 1024 ? (n / 1024).toFixed(1) + " kB" : (n || 0) + " B";

let S = null;   // the open editor session (one at a time)

function needSignIn() {
  $("view").innerHTML = `<div class="ed-gate"><h2>write a paper</h2>
    <p>The editor writes a draft record and your figures straight to <strong>your own PDS</strong> from this browser — there is no argestes server in the middle.
    Sign in with your atproto handle above, then come back.</p>
    <p><a class="btn" href="#/about">what is argestes?</a></p></div>`;
}

export function renderNew() {
  if (!getSession()) return needSignIn();
  const doc = drafts.newDoc(getSession().did);
  return openEditor(doc, { fresh: true });
}

export async function renderEditor(did, rkey) {
  const s = getSession();
  const view = $("view");
  if (!s) return needSignIn();
  if (s.did !== did) {
    view.innerHTML = `<div class="status err">this manuscript belongs to <code>${esc(did)}</code> — sign in as its owner to edit it.</div>
      <p><a href="#/">← papers</a></p>`;
    return;
  }
  view.innerHTML = `<div class="status" id="edBoot">opening draft…</div>`;
  let doc;
  try { doc = await drafts.open(did, rkey); }
  catch (e) { view.innerHTML = `<div class="status err">${esc(e.message || e)}</div><p><a href="#/papers">← papers</a></p>`; return; }
  return openEditor(doc, { fresh: !doc.exists });
}

async function openEditor(doc, opts = {}) {
  const s = getSession();
  const view = $("view");
  const key = `draft:${doc.did}/${doc.draftRkey}`;
  if (opts.fresh) history.replaceState(null, "", `#/edit/${doc.did}/${doc.draftRkey}`);

  // Local restore: workspace (tabs) and any unsaved text left by a reload.
  let ws = null, cached = null;
  try { ws = await store.getWorkspace(key); cached = await store.getBuffer(key); } catch (_) {}
  let restoredLocal = 0;
  if (cached?.texts) {
    for (const [path, text] of Object.entries(cached.texts)) {
      const f = doc.files[path];
      if (f && f.kind === "text" && typeof f.text === "string" && f.text !== text) {
        f.text = text; f.dirty = true; doc.dirty = true; restoredLocal++;
      }
    }
  }
  try {
    await drafts.hydrate(doc, { onStatus: (m) => { if ($("edBoot")) $("edBoot").textContent = m; } });
  } catch (e) { console.warn("argestes: hydrate", e); }

  const state = {
    session: s, doc, key,
    tabs: Array.isArray(ws?.tabs) ? ws.tabs.filter(p => doc.files[p]) : [],
    active: (ws?.active && doc.files[ws.active]) ? ws.active : "main.typ",
    saveTimer: null, bufTimer: null, compileTimer: null, compileSeq: 0,
    saving: null, conflict: null, editor: null, external: 0,
  };
  if (!state.tabs.length) state.tabs = ["main.typ"];
  if (!state.tabs.includes("main.typ")) state.tabs.unshift("main.typ");
  if (!doc.files[state.active]) state.active = "main.typ";
  S = state;

  view.innerHTML = `
    <div class="ed">
      <div class="ed-top">
        <a class="ghost-link" href="#/papers">← papers</a>
        <div class="ed-tabs" id="edTabs" role="tablist"></div>
        <div class="ed-actions">
          <span class="ed-status" id="edStatus" role="status" aria-live="polite"></span>
          <button class="ghost" id="edSave" title="save the draft to your PDS (Mod-s)">save</button>
          <button class="ghost" id="edPublish" title="write the paper record and delete the draft">publish</button>
          <button class="ghost danger" id="edDiscard" title="delete the draft record from your PDS">discard</button>
        </div>
      </div>
      <div id="edBanner"></div>
      <div class="ed-note" id="edNote">drafts are public records (<code>${esc(drafts.DRAFT)}</code>) on your PDS until you publish — this page just doesn't list them. discard deletes the record and your PDS reclaims the files only it referenced.</div>
      <div class="ed-body">
        <aside class="ed-side">
          <div class="ed-sec">
            <div class="ed-sec-title">files
              <span class="ed-sec-btns"><button class="mini" id="edAdd" title="add files">+ files</button><button class="mini" id="edAddDir" title="add a folder (keeps relative paths)">+ folder</button></span>
            </div>
            <div id="edFiles"></div>
            <div class="ed-drop" id="edDrop">drop figures, data,<br>included chapters here</div>
            <input id="edFileInput" type="file" multiple hidden/>
            <input id="edFolderInput" type="file" webkitdirectory multiple hidden/>
          </div>
          <div class="ed-sec">
            <div class="ed-sec-title">metadata</div>
            <label>title<input id="edTitle" spellcheck="true"/></label>
            <label>authors<input id="edAuthors" placeholder="semicolon-separated"/></label>
            <label>categories<input id="edCategories" placeholder="comma separated"/></label>
            <label>abstract<textarea id="edAbstract" rows="5"></textarea></label>
          </div>
        </aside>
        <div class="ed-src"><div id="edEditor"></div><div id="edBinary" class="ed-bin hidden"></div></div>
        <div class="ed-prev">
          <div class="ed-prev-head"><span id="edPrevStatus" class="ed-prev-status" role="status">preview</span>
            <span class="ed-prev-url">${esc(doc.did)}/${esc(doc.draftRkey)}</span></div>
          <div id="edPreview" class="render ed-render"></div>
          <div id="edDiag" class="ed-diag"></div>
        </div>
      </div>
    </div>`;

  state.editor = createEditor({
    parent: $("edEditor"),
    onChange: onDocChange,
    onSave: () => { save({ manual: true }).catch(() => {}); },
  });

  wireUi();
  renderMeta();
  renderTabs();
  renderFiles();
  renderActive();
  if (restoredLocal) setStatus(`restored ${restoredLocal} unsaved local buffer${restoredLocal === 1 ? "" : "s"} from this browser`);
  else if (!opts.fresh && doc.exists) setStatus(`draft ${String(doc.baseCid || "").slice(0, 12)}…`);
  scheduleCompile();
}

function teardown() {
  if (!S) return;
  clearTimeout(S.saveTimer); clearTimeout(S.bufTimer); clearTimeout(S.compileTimer);
  S = null;
}

function setStatus(msg) {
  if (S) S.status = msg;
  const el = $("edStatus");
  if (el) el.textContent = msg || "";
}

function wireUi() {
  $("edSave").onclick = () => { save({ manual: true }).catch(() => {}); };
  $("edPublish").onclick = () => { publish().catch(() => {}); };
  $("edDiscard").onclick = () => { discard().catch(() => {}); };
  $("edAdd").onclick = () => $("edFileInput").click();
  $("edAddDir").onclick = () => $("edFolderInput").click();
  $("edFileInput").onchange = async (e) => { await addFiles([...e.target.files]); e.target.value = ""; };
  $("edFolderInput").onchange = async (e) => {
    // webkitRelativePath starts with the chosen folder's own name; strip it so
    // #include "chapters/ch1.typ" works whatever the folder was called.
    const files = [...e.target.files];
    const root = files[0]?.webkitRelativePath?.split("/")[0];
    if (root) for (const f of files) {
      const rel = f.webkitRelativePath.split("/").slice(1).join("/");
      if (rel) Object.defineProperty(f, "_rel", { value: rel, configurable: true });
    }
    await addFiles(files);
    e.target.value = "";
  };

  const drop = $("edDrop");
  for (const t of ["dragover", "dragenter"]) drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", async (e) => {
    e.preventDefault(); drop.classList.remove("over");
    const files = [];
    if (e.dataTransfer?.items?.length) {
      const entries = [...e.dataTransfer.items].map(it => it.webkitGetAsEntry?.()).filter(Boolean);
      if (entries.length) { for (const en of entries) await walkEntry(en, "", files); }
    }
    if (!files.length && e.dataTransfer?.files?.length) files.push(...e.dataTransfer.files);
    await addFiles(files);
  });

  const bound = [
    ["edTitle", (v) => { S.doc.title = v; }],
    ["edAuthors", (v) => { S.doc.authors = v.split(";").map(x => x.trim()).filter(Boolean); }],
    ["edCategories", (v) => { S.doc.categories = v.split(",").map(x => x.trim()).filter(Boolean); }],
    ["edAbstract", (v) => { S.doc.abstract = v; }],
  ];
  for (const [id, apply] of bound) {
    $(id).addEventListener("input", (e) => { apply(e.target.value); S.doc.dirty = true; scheduleAutosave(); });
  }
}

async function walkEntry(entry, prefix, out) {
  if (entry.isFile) {
    const file = await new Promise((res, rej) => entry.file(res, rej));
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    Object.defineProperty(file, "_rel", { value: rel, configurable: true });
    out.push(file);
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
    for (const child of batch) await walkEntry(child, prefix ? `${prefix}/${entry.name}` : entry.name, out);
  }
}

// --- files, tabs, buffers -----------------------------------------------------
function renderTabs() {
  const el = $("edTabs");
  if (!el || !S) return;
  el.innerHTML = S.tabs.map((p) => {
    const f = S.doc.files[p];
    const dirty = f?.dirty ? `<span class="dot" title="unsaved changes">●</span>` : "";
    const close = p === "main.typ" ? "" : `<button class="ed-x" data-close="${esc(p)}" title="close tab">×</button>`;
    return `<span class="ed-tab ${p === S.active ? "on" : ""}" role="tab" aria-selected="${p === S.active}" data-tab="${esc(p)}">
      <span class="nm">${esc(p)}</span>${dirty}${close}</span>`;
  }).join("");
  el.querySelectorAll(".ed-tab").forEach((n) => {
    n.onclick = (e) => { if (e.target.closest(".ed-x")) return; openTab(n.dataset.tab); };
  });
  el.querySelectorAll(".ed-x").forEach((b) => b.onclick = (e) => { e.stopPropagation(); closeTab(b.dataset.close); });
}

function renderFiles() {
  const el = $("edFiles");
  if (!el || !S) return;
  const rows = [];
  const main = S.doc.files["main.typ"];
  rows.push(`<div class="ed-file ${S.active === "main.typ" ? "on" : ""}" data-path="main.typ">
    <span class="nm">main.typ</span><span class="tag">${main?.dirty ? "●" : "record"}</span></div>`);
  const others = Object.keys(S.doc.files).filter(p => p !== "main.typ").sort();
  for (const p of others) {
    const f = S.doc.files[p];
    const kind = f.kind === "url" ? "url" : f.kind === "text" ? "text" : "bin";
    const stateTag = f.dirty ? "pending" : f.cid ? fmtSize(f.size || 0) : "new";
    rows.push(`<div class="ed-file ${S.active === p ? "on" : ""}" data-path="${esc(p)}" title="${esc(p)}">
      <span class="nm">${esc(p)}</span><span class="tag">${kind} · ${stateTag}</span>
      <button class="mini ed-ren" data-path="${esc(p)}" title="rename path">✎</button>
      <button class="mini ed-del" data-path="${esc(p)}" title="remove from the draft">×</button></div>`);
  }
  el.innerHTML = rows.join("") || `<div class="ed-empty">no files yet</div>`;
  el.querySelectorAll(".ed-file").forEach((n) => {
    n.onclick = (e) => { if (e.target.closest("button")) return; openTab(n.dataset.path); };
  });
  el.querySelectorAll(".ed-ren").forEach((b) => b.onclick = (e) => { e.stopPropagation(); renameAsset(b.dataset.path); });
  el.querySelectorAll(".ed-del").forEach((b) => b.onclick = (e) => { e.stopPropagation(); removeAsset(b.dataset.path); });
}

function renderMeta() {
  const d = S.doc;
  $("edTitle").value = d.title || "";
  $("edAuthors").value = (d.authors || []).join("; ");
  $("edCategories").value = (d.categories || []).join(", ");
  $("edAbstract").value = d.abstract || "";
}

function openTab(path) {
  if (!S || !S.doc.files[path]) return;
  S.active = path;
  if (!S.tabs.includes(path)) S.tabs.push(path);
  renderTabs(); renderFiles(); renderActive(); saveWorkspace();
}

function closeTab(path) {
  if (!S || path === "main.typ") return;
  S.tabs = S.tabs.filter(t => t !== path);
  if (!S.tabs.length) S.tabs = ["main.typ"];
  if (S.active === path) S.active = S.tabs[0];
  renderTabs(); renderActive(); saveWorkspace();
}

function renderActive() {
  if (!S) return;
  const f = S.doc.files[S.active];
  const edPane = $("edEditor"), bin = $("edBinary");
  if (!f) return;
  if (f.kind === "text") {
    bin.classList.add("hidden");
    S.editor.view.dom.style.display = "";
    S.editor.open(S.active, f.text ?? "");
  } else {
    S.editor.view.dom.style.display = "none";
    bin.classList.remove("hidden");
    bin.innerHTML = binaryHtml(f);
  }
}

function binaryHtml(f) {
  const bits = [];
  if (f.kind === "url") bits.push(`<div class="status">external asset — <code>${esc(f.url)}</code></div>`);
  else {
    const st = f.dirty ? "pending upload" : f.cid ? `blob <code>${esc(String(f.cid).slice(0, 18))}…</code>` : "not uploaded";
    bits.push(`<div class="meta">${esc(f.mimeType || "unknown type")} · ${fmtSize(f.size || 0)} · ${st}</div>`);
  }
  const mime = f.mimeType || "";
  if (f.bytes && mime.startsWith("image/")) {
    if (!f._url) f._url = URL.createObjectURL(new Blob([f.bytes], { type: mime }));
    bits.push(`<img class="ed-img" src="${f._url}" alt="${esc(f.path)}"/>`);
  }
  bits.push(`<div class="meta">binary asset — not editable here. drop a new version on the files panel to replace it.</div>`);
  return `<div class="ed-bin-in"><strong>${esc(f.path)}</strong>${bits.join("")}</div>`;
}

function saveWorkspace() {
  if (!S) return;
  store.putWorkspace({ key: S.key, tabs: S.tabs, active: S.active, at: Date.now() }).catch(() => {});
}

// --- edits: autosave, local buffer cache, compile -----------------------------
function onDocChange(path, text) {
  if (!S) return;
  const f = S.doc.files[path];
  if (!f) return;
  if (f.text === text) return;
  f.text = text; f.dirty = true;
  S.doc.dirty = true;
  scheduleCompile(); scheduleAutosave(); scheduleBufferCache(); renderTabs();
}

function dirtyEnoughToSave(doc) {
  if (!doc.dirty) return false;
  if (String(doc.title || "").trim()) return true;
  if (String(doc.files["main.typ"]?.text || "").trim()) return true;
  return Object.keys(doc.files).length > 1;
}

function scheduleAutosave() {
  if (!S) return;
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(() => { if (S && dirtyEnoughToSave(S.doc)) save().catch(() => {}); }, 2500);
}

function scheduleBufferCache() {
  if (!S) return;
  clearTimeout(S.bufTimer);
  S.bufTimer = setTimeout(() => {
    if (!S) return;
    const texts = {};
    for (const [p, f] of Object.entries(S.doc.files)) if (f.kind === "text" && f.dirty) texts[p] = f.text ?? "";
    if (!Object.keys(texts).length) return;
    store.putBuffer({ key: S.key, texts, at: Date.now() }).catch(() => {});
  }, 400);
}

function scheduleCompile() {
  if (!S) return;
  clearTimeout(S.compileTimer);
  S.compileTimer = setTimeout(() => { compile().catch(() => {}); }, 450);
}

async function gatherFiles() {
  const files = {};
  for (const [path, f] of Object.entries(S.doc.files)) {
    if (path === "main.typ") continue;
    if (f.kind === "text") { if (f.text != null) files[path] = new TextEncoder().encode(f.text); }
    else if (f.kind === "binary") { if (f.bytes) files[path] = f.bytes; }
    else if (f.kind === "url" && f.url) {
      try { const r = await fetch(f.url); if (r.ok) files[path] = new Uint8Array(await r.arrayBuffer()); } catch (_) {}
    }
  }
  return files;
}

async function compile() {
  if (!S) return;
  const seq = ++S.compileSeq;
  const prev = $("edPreview"), diag = $("edDiag"), status = $("edPrevStatus");
  if (!htmlExportSupported()) {
    if (status) status.textContent = "preview needs WebAssembly JSPI (Chrome 137+)";
    return;
  }
  if (status) status.textContent = "compiling…";
  try {
    const files = await gatherFiles();
    if (seq !== S.compileSeq || !S) return;
    const src = S.doc.files["main.typ"]?.text ?? "";
    const res = await compileHtml(src, { files, key: "ed" });
    if (seq !== S.compileSeq || !S) return;
    mountHtml(prev, res.html);
    // The HTML exporter always emits one "under active development" warning;
    // it is noise in a live preview, so only real diagnostics reach the list.
    renderDiag((res.diagnostics || []).filter(d => !/html export is under active development/i.test(d.message || "")));
    if (status) status.textContent = `compiled ${new Date().toLocaleTimeString()}`;
  } catch (e) {
    if (seq !== S.compileSeq || !S) return;
    const raw = Array.isArray(e?.diagnostics) && e.diagnostics.length ? e.diagnostics : [{ severity: "error", message: String(e?.message || e) }];
    const list = raw.filter(d => !/html export is under active development/i.test(d.message || ""));
    renderDiag(list.length ? list : raw, true);
    if (status) status.textContent = "compile failed";
  }
}

function resolvePath(file) {
  const f = String(file || "").replace(/\\/g, "/");
  if (S.doc.files[f]) return f;
  const hits = Object.keys(S.doc.files).filter(p => f === p || f.endsWith("/" + p));
  hits.sort((a, b) => b.length - a.length);
  return hits[0] || null;
}

function renderDiag(list, failed = false) {
  const el = $("edDiag");
  if (!el) return;
  if (!list || !list.length) { el.innerHTML = ""; return; }
  const items = list.map((d) => {
    const sev = d.severity || "error";
    const path = d.file ? resolvePath(d.file) : null;
    const loc = path ? `${path}${d.line ? ":" + d.line : ""}` : "";
    return `<div class="ed-d" data-path="${esc(path || "")}" data-line="${d.line || ""}" tabindex="0">
      <span class="sev ${esc(sev)}">${esc(sev)}</span><span class="msg">${esc(d.message || "")}</span>${loc ? `<span class="loc">${esc(loc)}</span>` : ""}</div>`;
  });
  el.innerHTML = `<div class="ed-diag-head">${failed ? "compile failed" : `${list.length} diagnostic${list.length === 1 ? "" : "s"}`}</div>${items.join("")}`;
  el.querySelectorAll(".ed-d").forEach((n) => {
    const go = () => {
      const p = n.dataset.path, ln = Number(n.dataset.line);
      if (p && S.doc.files[p]) { openTab(p); if (ln) setTimeout(() => S?.editor.gotoLine(ln), 40); }
    };
    n.onclick = go;
    n.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } };
  });
}

// --- assets -------------------------------------------------------------------
async function addFiles(list) {
  if (!S) return;
  let added = 0;
  for (const file of list) {
    const raw = file._rel || file.webkitRelativePath || file.name;
    const path = String(raw).replace(/\\/g, "/").replace(/^\.?\//, "");
    if (!path || path === "main.typ") continue;
    if (path.split("/").some(seg => seg === ".." || seg === "")) continue;
    const buf = new Uint8Array(await file.arrayBuffer());
    const kind = drafts.isTextPath(path) ? "text" : "binary";
    const mime = drafts.mimeFor(path, file.type);
    const prev = S.doc.files[path];
    S.doc.files[path] = {
      path, kind,
      text: kind === "text" ? new TextDecoder().decode(buf) : null,
      bytes: kind === "binary" ? buf : null,
      loaded: true, mimeType: mime, size: buf.length,
      cid: prev?.cid || null, dirty: true,
    };
    if (!S.tabs.includes(path)) S.tabs.push(path);
    added++;
    S.editor.drop(path);
  }
  if (!added) return;
  S.doc.dirty = true;
  renderFiles(); renderTabs(); openTab(S.tabs[S.tabs.length - 1]);
  scheduleCompile(); scheduleAutosave();
  setStatus(`added ${added} file${added === 1 ? "" : "s"} — uploaded on the next save`);
}

function renameAsset(path) {
  if (!S || path === "main.typ") return;
  const next = window.prompt("new relative path", path);
  if (!next || next === path) return;
  const clean = String(next).replace(/\\/g, "/").replace(/^\.?\//, "");
  if (!clean || clean === "main.typ" || clean.split("/").some(s => s === ".." || s === "") || S.doc.files[clean]) {
    setStatus("bad or existing path"); return;
  }
  const f = S.doc.files[path];
  f.path = clean; S.doc.files[clean] = f; delete S.doc.files[path];
  f.dirty = true; S.doc.dirty = true;
  S.tabs = S.tabs.map(t => t === path ? clean : t);
  S.editor.drop(path); S.editor.drop(clean);
  if (S.active === path) S.active = clean;
  renderFiles(); renderTabs(); renderActive();
  scheduleCompile(); scheduleAutosave(); saveWorkspace();
  setStatus(`renamed to ${clean}`);
}

function removeAsset(path) {
  if (!S || path === "main.typ") return;
  if (!window.confirm(`remove ${path} from the draft?\n\nits blob stops being referenced when the draft is saved; the PDS reclaims unreferenced blobs.`)) return;
  delete S.doc.files[path];
  S.tabs = S.tabs.filter(t => t !== path);
  S.editor.drop(path);
  if (!S.tabs.length) S.tabs = ["main.typ"];
  if (S.active === path) S.active = S.tabs[0];
  S.doc.dirty = true;
  renderFiles(); renderTabs(); renderActive();
  scheduleCompile(); scheduleAutosave(); saveWorkspace();
  setStatus(`removed ${path} — save to write the new record`);
}

// --- save / conflict / publish / discard --------------------------------------
async function save({ force = false, manual = false } = {}) {
  if (!S) return;
  if (S.saving) return S.saving;
  if (!S.doc.dirty && S.doc.exists && !force) {
    if (manual) setStatus("nothing to save");
    return;
  }
  clearTimeout(S.saveTimer);
  S.saving = (async () => {
    setStatus("saving…");
    try {
      const res = await drafts.saveDraft(S.session, S.doc, { force, onStatus: (m) => setStatus(m) });
      S.conflict = null; renderBanner();
      try { await store.deleteBuffer(S.key); } catch (_) {}
      setStatus(`draft saved · ${String(res.cid || "").slice(0, 12)}… · ${new Date().toLocaleTimeString()}`);
      renderTabs(); renderFiles();
      return res;
    } catch (e) {
      if (e.code === "InvalidSwap") { S.conflict = { message: e.message }; renderBanner(); setStatus("conflict — the draft changed elsewhere"); }
      else setStatus("save failed: " + (e.message || e));
      throw e;
    } finally {
      S.saving = null;
      if (S && S.doc.dirty) scheduleAutosave();
    }
  })();
  return S.saving;
}

function renderBanner() {
  const el = $("edBanner");
  if (!el) return;
  if (!S?.conflict) { el.innerHTML = ""; return; }
  el.innerHTML = `<div class="ed-conflict" role="alert">
    <strong>conflict.</strong> the draft on your PDS was changed elsewhere (${esc(S.conflict.message || "")}).
    <button class="ghost" id="edDoReload">reload from PDS</button>
    <button class="ghost" id="edDoForce">overwrite with mine</button>
  </div>`;
  $("edDoReload").onclick = () => { reloadFromPds().catch((e) => setStatus("reload failed: " + (e.message || e))); };
  $("edDoForce").onclick = () => { save({ force: true, manual: true }).catch(() => {}); };
}

async function reloadFromPds() {
  const fresh = await drafts.reload(S.doc);
  S.doc = fresh;
  S.conflict = null;
  renderBanner();
  // drop editor states for buffers whose text changed, then re-open the active tab
  for (const [p, f] of Object.entries(S.doc.files)) if (f.kind === "text") S.editor.setText(p, f.text ?? "");
  S.tabs = S.tabs.filter(p => S.doc.files[p]);
  if (!S.tabs.includes("main.typ")) S.tabs.unshift("main.typ");
  if (!S.doc.files[S.active]) S.active = "main.typ";
  renderMeta(); renderFiles(); renderTabs(); renderActive();
  scheduleCompile();
  setStatus(`reloaded draft ${String(S.doc.baseCid || "").slice(0, 12)}…`);
}

async function publish() {
  if (!S) return;
  const doc = S.doc;
  if (!String(doc.title || "").trim()) {
    setStatus("add a title before publishing");
    $("edTitle")?.focus();
    return;
  }
  const msg = doc.paperRkey
    ? `Publish the new version of ${doc.paperRkey}? The draft record is deleted after the paper record is written.`
    : `Publish "${doc.title.trim()}" to your PDS? The draft record is deleted after the paper record is written.`;
  if (!window.confirm(msg)) return;
  setStatus("publishing…");
  try {
    const res = await drafts.publishDoc(S.session, doc, { onStatus: (m) => setStatus(m) });
    try { await store.deleteBuffer(S.key); await store.deleteWorkspace(S.key); } catch (_) {}
    // Let the app refresh its in-memory paper cache synchronously before the
    // route renders, so the page shows the bytes we just wrote (an edit of an
    // existing paper would otherwise render the stale cached copy).
    window.dispatchEvent(new CustomEvent("argestes:published", {
      detail: { did: doc.did, rkey: res.paperRkey, uri: res.uri, cid: res.cid, value: res.record },
    }));
    teardown();
    location.hash = `#/paper/${doc.did}/${res.paperRkey}`;
  } catch (e) {
    if (e.code === "InvalidSwap") { S.conflict = { message: e.message }; renderBanner(); setStatus("conflict — the draft changed elsewhere"); }
    else setStatus("publish failed: " + (e.message || e));
  }
}

async function discard() {
  if (!S) return;
  const doc = S.doc;
  const msg = doc.exists
    ? `Delete the draft record from your PDS?\n\nThe files only it referenced are reclaimed by your PDS. Nothing is published.`
    : `Throw away this unsaved draft?`;
  if (!window.confirm(msg)) return;
  try {
    if (doc.exists) { setStatus("deleting draft…"); await drafts.discardDoc(S.session, doc, { onStatus: (m) => setStatus(m) }); }
    try { await store.deleteBuffer(S.key); await store.deleteWorkspace(S.key); } catch (_) {}
    teardown();
    location.hash = "#/papers";
  } catch (e) {
    setStatus("discard failed: " + (e.message || e));
  }
}

// Leaving the editor drops its timers and the CodeMirror view; the router owns
// the DOM from here and replaces #view's contents.
window.addEventListener("hashchange", () => {
  if (!S) return;
  const h = location.hash || "#/";
  if (/^#\/(new|edit\/[^/]+\/[^/]+)$/.test(h)) return;
  const view = S.editor?.view;
  teardown();
  try { view?.destroy?.(); } catch (_) {}
});
