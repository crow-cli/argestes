// app.js — hash-routed viewer over a PDS. Views: papers list, paper (Typst
// render), repo browser, raw record. Everything client-side; no backend.
import { COLLECTION, pdsBase, setPdsBase, listPapers, listRepos, describeRepo,
         listRecords, getRecord, resolveIdentity, toPaper, fetchAsset } from "./lib/pds.js";
import { renderTypst } from "./lib/typst.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
const fmtDate = (ms) => ms ? new Date(ms).toISOString().slice(0,10) : "undated";
function bytesToB64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

let papers = [];
let loaded = false;
const state = { query: "" };

// --- PDS config bar ----------------------------------------------------------
function renderConfig() {
  $("pdsUrl").value = pdsBase();
  $("pdsForm").onsubmit = (e) => {
    e.preventDefault();
    setPdsBase($("pdsUrl").value.trim());
    papers = []; loaded = false;
    route();
  };
}

// --- papers list -------------------------------------------------------------
function cardHtml(p) {
  const abs = p.abstract.length > 260 ? p.abstract.slice(0,260).trimEnd()+"…" : p.abstract;
  return `<div class="card">
    <h3><a href="#/paper/${esc(p.did)}/${esc(p.rkey)}">${esc(p.title)}</a></h3>
    <div class="meta">${esc(p.authors.join(", ")||"anonymous")} · @${esc(p.handle)} · ${fmtDate(p.createdAt)}
      ${p.categories.map(c=>`<span class="chip">${esc(c)}</span>`).join(" ")}</div>
    ${abs?`<p>${esc(abs)}</p>`:""}
    <div class="uri">${esc(p.uri)}</div>
  </div>`;
}

async function renderList() {
  const view = $("view");
  view.innerHTML = `
    <div class="filters"><input id="q" type="search" placeholder="filter titles, abstracts, authors…" value="${esc(state.query)}"/></div>
    <div class="status" id="status">${loaded?"":"reading repos…"}</div>
    <div id="cards"></div>`;
  $("q").addEventListener("input", e => { state.query = e.target.value; paint(); });
  if (!loaded) {
    try {
      papers = await listPapers();
      loaded = true;
    } catch (e) {
      $("status").textContent = "error: " + (e.message||e);
      return;
    }
  }
  paint();
}

function paint() {
  if (!$("cards")) return;
  const q = state.query.trim().toLowerCase();
  const shown = papers.filter(p => !q ||
    [p.title,p.abstract,p.authors.join(" "),p.handle,p.categories.join(" ")].join(" ").toLowerCase().includes(q));
  $("status").textContent = `${papers.length} paper${papers.length===1?"":"s"} on ${pdsBase()}` + (q?` · ${shown.length} match`:"");
  $("cards").innerHTML = shown.length ? shown.map(cardHtml).join("")
    : `<div class="empty">no papers${q?" match":""} — <a href="#/repos">browse repos</a></div>`;
}

// --- paper (Typst render) ----------------------------------------------------
async function renderPaper(did, rkey) {
  const view = $("view");
  view.innerHTML = `<div class="status">compiling Typst…</div>`;
  let p = papers.find(x => x.did===did && x.rkey===rkey);
  try {
    if (!p) {
      const id = await resolveIdentity(did);
      const rec = await getRecord(did, COLLECTION, rkey);
      p = toPaper(id, rec.uri, rec.value);
    }
    if (!p) throw new Error("not a paper record");
  } catch (e) {
    view.innerHTML = `<div class="status err">${esc(e.message||e)}</div><p><a href="#/">← papers</a></p>`;
    return;
  }
  const assets = p.assets || {};
  const assetNames = Object.keys(assets);
  // Fetch every asset once; shared by the SVG tab and the HTML endpoint.
  const filesPromise = (async () => {
    const out = {}, failed = [];
    for (const name of assetNames) {
      try { out[name] = await fetchAsset(p.did, assets[name]); }
      catch (e) { failed.push(`${name} (${e.message || e})`); }
    }
    if (failed.length) throw new Error("asset fetch failed: " + failed.join("; "));
    return out;
  })();
  filesPromise.catch(() => {}); // surfaced by whichever tab awaits it
  view.innerHTML = `
    <div class="paper-head">
      <a href="#/">← papers</a>
      <h2>${esc(p.title)}</h2>
      <div class="meta">${esc(p.authors.join(", ")||"anonymous")} · @${esc(p.handle)} · ${fmtDate(p.createdAt)}
        ${p.categories.map(c=>`<span class="chip">${esc(c)}</span>`).join(" ")}
        ${assetNames.length?`<span class="chip">${assetNames.length} asset${assetNames.length===1?"":"s"}</span>`:""}</div>
      <div class="uri">${esc(p.uri)}</div>
      <div class="tabs"><button id="tabRender" class="on">rendered</button><button id="tabHtml">HTML</button><button id="tabSource">typst source</button><button id="tabJson">record</button></div>
    </div>
    <div id="render" class="render"><div class="status">compiling Typst…</div></div>
    <iframe id="htmlview" class="htmlview hidden" title="HTML rendering"></iframe>
    <pre id="source" class="block hidden"></pre>
    <pre id="json" class="block hidden"></pre>`;
  $("source").textContent = p.typst;
  const recordAssets = Object.fromEntries(assetNames.map(name => {
    const a = assets[name];
    return [name, a.kind === "blob"
      ? { "$type": "blob", ref: { "$link": a.cid }, mimeType: a.mimeType, size: a.size }
      : { url: a.url }];
  }));
  $("json").textContent = JSON.stringify({ uri:p.uri, value:{ title:p.title, authors:p.authors, abstract:p.abstract, categories:p.categories, createdAt:new Date(p.createdAt).toISOString(), typst:"<"+p.typst.length+" chars>", ...(assetNames.length?{ assets: recordAssets }:{}) } }, null, 2);
  let htmlLoaded = false;
  const show = (which) => {
    for (const t of ["Render","Html","Source","Json"]) $("tab"+t).classList.toggle("on", t.toLowerCase()===which);
    $("render").classList.toggle("hidden", which!=="render");
    $("htmlview").classList.toggle("hidden", which!=="html");
    $("source").classList.toggle("hidden", which!=="source");
    $("json").classList.toggle("hidden", which!=="json");
    if (which==="html" && !htmlLoaded) loadHtml();
  };
  async function loadHtml() {
    htmlLoaded = true;
    const frame = $("htmlview");
    try {
      const files = await filesPromise;
      const assetsB64 = {};
      for (const [name, bytes] of Object.entries(files)) assetsB64[name] = bytesToB64(bytes);
      const res = await fetch("/render", { method:"POST", headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ typst:p.typst, title:p.title, authors:p.authors, assets: assetsB64 }) });
      if (!res.ok) throw new Error(await res.text());
      frame.srcdoc = await res.text();
    } catch (e) {
      frame.srcdoc = `<pre style="color:#b91c1c;padding:1rem">HTML render failed: ${esc(e.message||e)}</pre>`;
    }
  }
  $("tabRender").onclick=()=>show("render");
  $("tabHtml").onclick=()=>show("html");
  $("tabSource").onclick=()=>show("source");
  $("tabJson").onclick=()=>show("json");
  try {
    const files = await filesPromise;
    await renderTypst(p.typst, $("render"), { files, key: p.did + "/" + p.rkey });
  } catch (e) {
    $("render").innerHTML = `<div class="status err">Typst render failed: ${esc(e.message||e)}</div>
      <p>The source is still available under “typst source”.</p>`;
  }
}

// --- repo browser ------------------------------------------------------------
async function renderRepos() {
  const view = $("view");
  view.innerHTML = `<div class="status">listing repos…</div><div id="repos"></div>`;
  let repos;
  try { repos = await listRepos(); }
  catch (e) { view.innerHTML = `<div class="status err">${esc(e.message||e)}</div>`; return; }
  $("repos").innerHTML = repos.map(r => `
    <div class="card repo" data-did="${esc(r.did)}">
      <h3><a href="#/repo/${esc(r.did)}">${esc(r.did)}</a></h3>
      <div class="meta">head <code>${esc(r.head||"")}</code> · rev ${esc(r.rev||"")} · ${r.active?"active":"inactive"}</div>
    </div>`).join("") || `<div class="empty">no repos</div>`;
}

async function renderRepo(did) {
  const view = $("view");
  view.innerHTML = `<div class="status">describing repo…</div>`;
  let desc;
  try { desc = await describeRepo(did); }
  catch (e) { view.innerHTML = `<div class="status err">${esc(e.message||e)}</div>`; return; }
  const cols = desc.collections || [];
  view.innerHTML = `
    <div class="paper-head"><a href="#/repos">← repos</a>
      <h2>${esc(desc.handle||did)}</h2><div class="uri">${esc(did)}</div></div>
    <div id="cols">${cols.map(c=>`<div class="card col" data-col="${esc(c)}"><h3>${esc(c)}</h3><div class="meta">loading…</div></div>`).join("")}</div>`;
  for (const c of cols) {
    const el = document.querySelector(`.col[data-col="${CSS.escape(c)}"]`);
    try {
      const recs = await listRecords(did, c);
      el.querySelector(".meta").innerHTML = `${recs.length} record${recs.length===1?"":"s"} · ` +
        recs.slice(0,20).map(r=>{
          const rkey=r.uri.split("/").pop();
          return `<a href="#/record/${esc(did)}/${esc(c)}/${esc(rkey)}">${esc(rkey)}</a>`;
        }).join(" · ");
    } catch (e) { el.querySelector(".meta").textContent = "error: "+(e.message||e); }
  }
}

async function renderRecord(did, collection, rkey) {
  const view = $("view");
  view.innerHTML = `<div class="status">fetching record…</div>`;
  try {
    const rec = await getRecord(did, collection, rkey);
    view.innerHTML = `
      <div class="paper-head"><a href="#/repo/${esc(did)}">← repo</a>
        <h2>${esc(collection)}</h2><div class="uri">${esc(rec.uri)}</div></div>
      <pre class="block">${esc(JSON.stringify(rec.value, null, 2))}</pre>`;
  } catch (e) {
    view.innerHTML = `<div class="status err">${esc(e.message||e)}</div>`;
  }
}

// --- router ------------------------------------------------------------------
function route() {
  const h = location.hash || "#/";
  document.querySelectorAll("nav a").forEach(a=>a.classList.remove("on"));
  const on = k => document.querySelector(`nav a[data-nav="${k}"]`)?.classList.add("on");
  let m;
  if ((m = /^#\/paper\/([^/]+)\/([^/]+)$/.exec(h))) return renderPaper(decodeURIComponent(m[1]), decodeURIComponent(m[2]));
  if ((m = /^#\/record\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(h))) return renderRecord(decodeURIComponent(m[1]), decodeURIComponent(m[2]), decodeURIComponent(m[3]));
  if ((m = /^#\/repo\/([^/]+)$/.exec(h))) { on("repos"); return renderRepo(decodeURIComponent(m[1])); }
  if (h === "#/repos") { on("repos"); return renderRepos(); }
  on("papers"); return renderList();
}
window.addEventListener("hashchange", route);
renderConfig();
route();
