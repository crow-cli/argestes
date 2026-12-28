// app.js — argestes thin client: a hash-routed viewer over a PDS with a local
// WASM search index and CID verification. Everything is client-side; the
// server only hands out the page.
import { COLLECTION, pdsBase, listRepos, describeRepo,
         listRecords, getRecord, getProofCar, getRepoCar, getLatestCommit, resolveIdentity, toPaper,
         fetchAsset, getSession, clearSession, setPdsBase } from "./lib/pds.js";
import * as store from "./lib/store.js";
import { publishShards, discoverPeers, peerSearch, verifyHit, bumpPeer } from "./lib/shards.js";
import { noteView, recommend } from "./lib/recommend.js";
import { renderTypst } from "./lib/typst.js";
import { compileHtml, mountHtml, htmlExportSupported } from "./lib/html-render.js";
import { engine } from "./lib/engine.js";
import { loadSeed } from "./lib/seed.js";
import { initOAuth, signIn as oauthSignIn, signOut as oauthSignOut, oauthAvailable } from "./lib/oauth.js";
import { attachHandleSuggest } from "./lib/handle-suggest.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
const fmtDate = (ms) => ms ? new Date(ms).toISOString().slice(0,10) : "undated";

let papers = [];
let loaded = false;     // hydrated (from IndexedDB or the PDS)
let eng = null;         // argestes-core wasm module
let index = null;       // WASM SearchIndex
let indexMs = 0;
const state = { query: "", crawl: "", peers: "" };
let seedBlobs = null;   // cid → bytes from app/seed.json (seed mode only)
let crawlEpoch = 0;     // bumps when the configured PDS changes
let refreshing = null;
let lastRefresh = 0;
let peerTimer = null;   // debounce for peer fan-out
let peerSeq = 0;        // ignore stale fan-out results

// --- the WASM engine + local index -------------------------------------------
async function initEngine() {
  try { eng = await engine(); }
  catch (e) { console.error("argestes-core failed to load:", e); }
}
const engineReady = initEngine();

function stripTypst(src) {
  return String(src).replace(/\/\/[^\n]*/g, " ").replace(/[\\#][A-Za-z]+/g, " ");
}

function verifyPaper(p) {
  if (!eng || !p.cid || !p.raw) return null;
  try { return eng.verify_record_cid(JSON.stringify(p.raw), p.cid); }
  catch (_) { return null; }
}

function buildIndex() {
  if (!eng) return;
  const t0 = performance.now();
  index = new eng.SearchIndex();
  for (const p of papers) {
    p.verified = verifyPaper(p);
    index.add_doc(p.did, p.rkey, p.title, p.abstract + " " + stripTypst(p.typst));
  }
  indexMs = performance.now() - t0;
}

// --- warm start + delta crawl (M3) -------------------------------------------
// Papers live in IndexedDB; a load paints from cache first, then lists the
// PDS repos and fetches only what changed: full getRepo CAR for a new repo,
// getRepo?since=<rev> diff CAR for a moved one. parse_repo_diff (WASM) checks
// every block hash and hands back the changed records.
function upsertPapers(more) {
  if (!more.length) return false;
  const byUri = new Map(papers.map(p => [p.uri, p]));
  for (const p of more) byUri.set(p.uri, p);
  papers = [...byUri.values()].sort((a, b) => b.createdAt - a.createdAt);
  return true;
}

// No PDS configured (the public https site): load the static seed snapshot
// built by scripts/build_seed.py. No network beyond this file; records are
// still CID-verified in WASM and its asset blobs come inline.
async function hydrateSeed() {
  try {
    const seed = await loadSeed();
    papers = seed.papers.sort((a, b) => b.createdAt - a.createdAt);
    seedBlobs = seed.blobs;
    buildIndex();
    loaded = true;
    state.crawl = "static seed snapshot (no PDS configured)";
  } catch (e) {
    loaded = true;
    state.crawl = "seed unavailable: " + (e.message || e);
  }
}

async function hydrate() {
  await engineReady;
  if (!pdsBase()) { await hydrateSeed(); return; }
  try {
    const cached = await store.getPapersForPds(pdsBase());
    if (cached.length) {
      papers = cached.sort((a, b) => b.createdAt - a.createdAt);
      buildIndex();
      loaded = true;
      state.crawl = "warm start from IndexedDB · checking PDS…";
    }
  } catch (e) { console.warn("argestes: IndexedDB unavailable", e); }
}

async function doRefresh() {
  if (!eng) return;
  const pds = pdsBase();
  if (!pds) return;      // seed mode: nothing to crawl
  const epoch = crawlEpoch;
  const t0 = performance.now();
  const repos = await listRepos();
  const states = new Map((await store.getRepoStates()).filter(s => s.pds === pds).map(s => [s.did, s]));
  let changed = false, fetched = 0, diffBytes = 0, added = 0, failed = 0;
  for (const r of repos) {
    if (epoch !== crawlEpoch) return;
    const st = states.get(r.did);
    if (st && st.rev === r.rev) continue;       // head unchanged → nothing to fetch
    try {
      const car = await getRepoCar(r.did, st?.rev);   // undefined since → full repo
      const diff = JSON.parse(eng.parse_repo_diff(car));  // "{}" on parse failure
      if (!diff.records) throw new Error("CAR rejected");
      const id = await resolveIdentity(r.did);
      const recs = diff.records.filter(x => x.collection === COLLECTION);
      const ps = recs.map(x => toPaper(id, `at://${r.did}/${x.collection}/${x.rkey}`, x.value, x.cid)).filter(Boolean);
      for (const p of ps) p.pds = pds;
      if (upsertPapers(ps)) { changed = true; added += ps.length; }
      await store.putPapers(ps);
      await store.putRepoState({ did: r.did, rev: r.rev, root: r.head || diff.root, pds, lastCheck: Date.now() });
      fetched++; diffBytes += car.length;
      if (st?.rev) state.crawl = `delta: +${ps.length} record${ps.length === 1 ? "" : "s"} from ${String(r.did).slice(8, 16)}… (${car.length} B)`;
    } catch (e) {
      failed++;
      console.warn("argestes: repo refresh failed", r.did, e);
    }
  }
  if (changed) { buildIndex(); loaded = true; }
  const ms = performance.now() - t0;
  state.crawl = fetched
    ? `crawled ${fetched} repo${fetched === 1 ? "" : "s"} · ${diffBytes} B${added ? ` · +${added} paper${added === 1 ? "" : "s"}` : ""} · ${ms.toFixed(0)} ms`
    : `PDS up to date · ${repos.length} repo${repos.length === 1 ? "" : "s"} · ${ms.toFixed(0)} ms`;
  if (failed) state.crawl += ` · ${failed} failed`;
  loaded = true;
}

function refreshAll() {
  if (refreshing) return refreshing;
  if (Date.now() - lastRefresh < 1500) return Promise.resolve();
  refreshing = doRefresh().catch(e => {
    state.crawl = "crawl error: " + (e.message || e);
  }).finally(() => { refreshing = null; lastRefresh = Date.now(); if ($("status")) paint(); });
  return refreshing;
}

// --- shard publish + peer fan-out (M4) ---------------------------------------
async function doPublish() {
  await oauthReady;
  const s = getSession();
  const out = $("pubStatus");
  if (!s || !eng || !out) return;
  out.textContent = "building shards…";
  try {
    const docs = papers.map(p => ({
      uri: p.uri, cid: p.cid || "", title: p.title, authors: p.authors || [],
      categories: p.categories || [], createdAt: p.createdAt || 0,
      abstract: p.abstract || "", body: stripTypst(p.typst || ""),
    }));
    const res = await publishShards(eng, s, docs, (i, n) => { out.textContent = `publishing shard ${i}/${n}…`; });
    out.textContent = `published ${res.buckets} shard record${res.buckets === 1 ? "" : "s"} · ${res.bytes} B`;
  } catch (e) {
    out.textContent = "publish failed: " + (e.message || e);
  }
}

// A query is also a crawl: ask peers' shard records for the query buckets,
// verify every shard blob/proof and every hit's record proof, then fold the
// verified papers into the local index (so the next query is local).
async function peerFanOut(q) {
  const seq = ++peerSeq;
  const query = q.trim();
  if (!eng || !query || !pdsBase()) { state.peers = ""; return; }   // no PDS → no peer discovery
  const epoch = crawlEpoch;
  const peers = await discoverPeers(getSession()?.did);
  if (!peers.length || seq !== peerSeq) return;
  state.peers = "asking peers…";
  if ($("status")) paint();
  const have = new Set(papers.map(p => p.uri));
  const candidates = [];
  let stats;
  try {
    stats = await peerSearch(eng, {
      query, peers,
      onHit: (h, peer) => { if (!have.has(h.uri)) { have.add(h.uri); candidates.push({ h, peer }); } },
    });
  } catch (e) {
    state.peers = "peer error: " + (e.message || e);
    if ($("status")) paint();
    return;
  }
  if (epoch !== crawlEpoch || seq !== peerSeq) return;
  let verified = 0;
  for (const { h, peer } of candidates.slice(0, 5)) {
    try {
      const p = await verifyHit(eng, h, peer, pdsBase());
      if (p) { upsertPapers([p]); await store.putPapers([p]); verified++; }
      await bumpPeer(peer, { ok: 1 });
    } catch (e) {
      await bumpPeer(peer, { fail: 1 });
    }
  }
  if (epoch !== crawlEpoch || seq !== peerSeq) return;
  if (verified) { buildIndex(); loaded = true; }
  const warm = [stats.warm ? `${stats.warm} warm` : "", stats.skipped ? `${stats.skipped} absent@rev` : ""].filter(Boolean).join(" · ");
  state.peers = `peers: ${stats.peers} repo${stats.peers === 1 ? "" : "s"} · ${stats.shards} shard${stats.shards === 1 ? "" : "s"} · ${stats.hits} hit${stats.hits === 1 ? "" : "s"}${verified ? ` · ${verified} verified` : ""}${stats.failed ? ` · ${stats.failed} rejected` : ""}${warm ? ` · ${warm}` : ""}`;
  if ($("status")) paint();
}

function schedulePeerFanOut() {
  clearTimeout(peerTimer);
  const q = state.query.trim();
  if (!q) { peerSeq++; state.peers = ""; return; }
  peerTimer = setTimeout(() => { peerFanOut(q); }, 220);
}

// --- sign-in (atproto OAuth: handle → your PDS; tokens stay in this browser) --
let oauthInitError = "";

function renderAuth() {
  const box = $("auth");
  if (!box) return;
  const s = getSession();
  const navWrite = $("navWrite");
  if (navWrite) navWrite.hidden = !s;
  if (s) {
    box.innerHTML = `<span class="session">signed in as <strong>@${esc(s.handle || s.did)}</strong></span>
      <a class="ghost-link" href="#/new">write</a>
      <a class="ghost-link" href="#/repo/${esc(s.did)}">my repo</a>
      <button class="ghost" id="signout">sign out</button>`;
    $("signout").onclick = async () => {
      $("signout").disabled = true;
      try { await oauthSignOut(s.did); } catch (e) { console.warn("argestes: sign out", e); }
      // drop the PDS the session pointed the crawler at (keep a manual choice)
      try {
        const auto = localStorage.getItem("argestes:pds.auto");
        if (auto && localStorage.getItem("argestes:pds") === auto) {
          localStorage.removeItem("argestes:pds");
          localStorage.removeItem("argestes:pds.auto");
          crawlEpoch++;
        }
      } catch (_) {}
      renderAuth();
      route();
    };
    return;
  }
  if (!oauthAvailable()) {
    box.innerHTML = `<span class="session">sign-in needs https or <code>http://127.0.0.1</code></span>`;
    return;
  }
  box.innerHTML = `<form id="signinForm" class="authform" aria-label="sign in with your atproto handle">
      <div class="combo">
        <input id="sHandle" spellcheck="false" autocapitalize="none" autocomplete="username"
          role="combobox" aria-label="atproto handle" aria-autocomplete="list" aria-expanded="false"
          aria-controls="sHandleList" placeholder="your atproto handle"/>
        <ul id="sHandleList" class="suggest" role="listbox" aria-label="matching atproto accounts" hidden></ul>
      </div>
      <button class="ghost" type="submit" id="sSignin">sign in</button>
      <span class="autherr" id="authErr" role="alert"></span>
    </form>`;
  attachHandleSuggest($("sHandle"), $("sHandleList"), { onPick: () => $("signinForm").requestSubmit() });
  $("signinForm").onsubmit = async (e) => {
    e.preventDefault();
    const h = $("sHandle").value.trim().replace(/^@/, "");
    const err = $("authErr");
    err.textContent = "";
    if (!h) { $("sHandle").focus(); return; }
    const btn = $("sSignin");
    btn.disabled = true; btn.setAttribute("aria-busy", "true"); btn.textContent = "signing in…";
    try {
      await oauthSignIn(h);
    } catch (ex) {
      err.textContent = String(ex.message || ex);
      btn.disabled = false; btn.removeAttribute("aria-busy"); btn.textContent = "sign in";
    }
  };
  if (oauthInitError) $("authErr").textContent = oauthInitError;
}

// --- papers list (searched through the WASM index) ---------------------------
function cardHtml(p) {
  const abs = p.abstract.length > 260 ? p.abstract.slice(0,260).trimEnd()+"…" : p.abstract;
  const chips = [
    ...p.categories.map(c => `<span class="chip">${esc(c)}</span>`),
    p.verified === true ? `<span class="chip ok" title="${esc(p.cid || "")}">verified ✓</span>` : "",
    p.verified === false ? `<span class="chip bad" title="${esc(p.cid || "")}">cid ✗</span>` : "",
    p.via ? `<span class="chip ok" title="found via a peer's shard, verified against the record proof">via shard ✓</span>` : "",
    p.score != null ? `<span class="chip score">${p.score.toFixed(2)}</span>` : "",
  ].filter(Boolean).join(" ");
  return `<div class="card">
    <h3><a href="#/paper/${esc(p.did)}/${esc(p.rkey)}">${esc(p.title)}</a></h3>
    <div class="meta">${esc(p.authors.join(", ")||"anonymous")} · @${esc(p.handle)} · ${fmtDate(p.createdAt)} ${chips}</div>
    ${abs?`<p>${esc(abs)}</p>`:""}
    <div class="uri">${esc(p.uri)}</div>
  </div>`;
}

async function renderList() {
  const view = $("view");
  view.innerHTML = `
    <div class="filters"><input id="q" type="search" aria-label="search papers" placeholder="search the local index — titles, abstracts, typst source…" value="${esc(state.query)}"/>
      ${getSession() ? `<button id="pubShards" class="ghost" title="publish your local index as science.argestes.shard bucket records">publish shards</button><span id="pubStatus" class="pubstatus" role="status" aria-live="polite"></span>` : ""}</div>
    <div class="status" id="status" role="status" aria-live="polite">${loaded?"":"reading repos…"}</div>
    <div id="recs"></div>
    <h2 class="sr-only">papers</h2>
    <div id="cards"></div>`;
  $("q").addEventListener("input", e => { state.query = e.target.value; paint(); schedulePeerFanOut(); });
  if ($("pubShards")) $("pubShards").onclick = doPublish;
  if (!loaded) {
    try {
      await hydrate();
      if (loaded) paint();            // warm: paint from IndexedDB before the network
      await engineReady;
      if (!index) { buildIndex(); loaded = true; }
    } catch (e) {
      $("status").textContent = "error: " + (e.message||e);
      return;
    }
  }
  paint();
  try { await refreshAll(); } catch (e) { /* reported in state.crawl */ }
  paint();
}

function paint() {
  if (!$("cards")) return;
  const q = state.query.trim();
  let shown, matchInfo = "";
  if (q && index) {
    const t0 = performance.now();
    const hits = JSON.parse(index.search(q, 50));
    const ms = performance.now() - t0;
    const byKey = new Map(papers.map(p => [p.did + "/" + p.rkey, p]));
    shown = hits.map(h => {
      const p = byKey.get(h.did + "/" + h.rkey);
      return p ? Object.assign({}, p, { score: h.score }) : null;
    }).filter(Boolean);
    matchInfo = ` · ${shown.length} match${shown.length===1?"":"es"} · ${ms.toFixed(2)} ms`;
  } else if (q) {
    const qq = q.toLowerCase();
    shown = papers.filter(p => [p.title,p.abstract,p.authors.join(" "),p.handle,p.categories.join(" ")].join(" ").toLowerCase().includes(qq));
    matchInfo = ` · ${shown.length} match${shown.length===1?"":"es"}`;
  } else {
    shown = papers;
  }
  const idx = index ? ` · ${index.doc_count()} docs, ${index.term_count()} terms (indexed in ${indexMs.toFixed(0)} ms)` : "";
  const crawl = state.crawl ? ` · ${state.crawl}` : "";
  const peer = state.peers ? ` · ${state.peers}` : "";
  const where = pdsBase() ? `on ${pdsBase()}` : "from the static seed snapshot";
  $("status").textContent = `${papers.length} paper${papers.length===1?"":"s"} ${where}${idx}${matchInfo}${crawl}${peer}`;
  $("cards").innerHTML = shown.length ? shown.map(cardHtml).join("")
    : `<div class="empty">no papers${q?" match":""} — <a href="#/repos">browse repos</a></div>`;
  const recBox = $("recs");
  if (recBox) {
    if (!q) {
      const recs = recommend(eng, papers, 3);
      recBox.innerHTML = recs.length
        ? `<div class="recs"><div class="recs-title">recommended for you</div>` + recs.map(({ paper: r, reason, score }) =>
            `<a class="rec" href="#/paper/${esc(r.did)}/${esc(r.rkey)}">
               <span class="rec-title">${esc(r.title)}</span>
               <span class="meta">${esc(r.authors.join(", ") || "anonymous")}${reason ? ` · <span class="chip">${esc(reason)}</span>` : ""}</span>
             </a>`).join("") + `</div>`
        : "";
    } else recBox.innerHTML = "";
  }
}

// --- paper (Typst render) ----------------------------------------------------
// Resolve the record's asset map to bytes: seed blobs in seed mode (cid-checked),
// otherwise blobs from the author's PDS / external URLs.
async function fetchPaperFiles(p) {
  const out = {}, failed = [];
  for (const [name, a] of Object.entries(p.assets || {})) {
    try {
      if (!pdsBase() && a.kind === "blob" && seedBlobs && seedBlobs.has(a.cid)) {
        const bytes = seedBlobs.get(a.cid);
        if (eng && !eng.verify_raw_cid(bytes, a.cid)) throw new Error("blob cid mismatch");
        out[name] = bytes;
      } else out[name] = await fetchAsset(p.did, a);
    } catch (e) { failed.push(`${name} (${e.message || e})`); }
  }
  if (failed.length) throw new Error("asset fetch failed: " + failed.join("; "));
  return out;
}

async function renderPaper(did, rkey) {
  const view = $("view");
  view.innerHTML = `<div class="status">compiling Typst…</div>`;
  let p = papers.find(x => x.did===did && x.rkey===rkey);
  try {
    if (!p) {
      // resolve the DID document → the PDS that holds this record, on any host
      const id = await resolveIdentity(did);
      if (!id.pds) throw new Error("could not resolve a PDS for " + did);
      const rec = await getRecord(did, COLLECTION, rkey);
      p = toPaper(id, rec.uri, rec.value, rec.cid);
    }
    if (!p) throw new Error("not a paper record");
  } catch (e) {
    view.innerHTML = `<div class="status err">${esc(e.message||e)}</div><p><a href="#/">← papers</a></p>`;
    return;
  }
  await engineReady;
  noteView(eng, p);            // local-only profile → recommendations
  const verified = p.verified !== undefined ? p.verified : verifyPaper(p);
  const assets = p.assets || {};
  const assetNames = Object.keys(assets);
  // Fetch every asset once; both renderers mount them in their VFS.
  const filesPromise = fetchPaperFiles(p);
  filesPromise.catch(() => {}); // surfaced by the render tab
  const verifyChip = verified === true
    ? `<span class="chip ok" title="cid ${esc(p.cid || "")} · record bytes hash to this cid">verified ✓</span>`
    : verified === false ? `<span class="chip bad" title="cid ${esc(p.cid || "")}">cid mismatch</span>` : "";
  view.innerHTML = `
    <div class="paper-head">
      <a href="#/">← papers</a>
      ${getSession()?.did === p.did ? `<a class="ghost-link" href="#/edit/${esc(p.did)}/${esc(p.rkey)}">edit</a>` : ""}
      <h2>${esc(p.title)}</h2>
      <div class="meta">${esc(p.authors.join(", ")||"anonymous")} · @${esc(p.handle)} · ${fmtDate(p.createdAt)}
        ${p.categories.map(c=>`<span class="chip">${esc(c)}</span>`).join(" ")}
        ${verifyChip}
        <span id="proofbox"></span>
        ${assetNames.length?`<span class="chip">${assetNames.length} asset${assetNames.length===1?"":"s"}</span>`:""}</div>
      <div class="uri">${esc(p.uri)}</div>
      <div class="tabs"><button id="tabHtml" class="on">html</button><button id="tabRender">svg</button><button id="tabSource">typst source</button><button id="tabJson">record</button></div>
    </div>
    <div id="diag"></div>
    <div id="html" class="render"><div class="status">compiling Typst → HTML…</div></div>
    <div id="render" class="render hidden"></div>
    <pre id="source" class="block hidden"></pre>
    <pre id="json" class="block hidden"></pre>`;
  $("source").textContent = p.typst;
  const recordAssets = Object.fromEntries(assetNames.map(name => {
    const a = assets[name];
    return [name, a.kind === "blob"
      ? { "$type": "blob", ref: { "$link": a.cid }, mimeType: a.mimeType, size: a.size }
      : { url: a.url }];
  }));
  $("json").textContent = JSON.stringify({ uri:p.uri, cid:p.cid, value:{ title:p.title, authors:p.authors, abstract:p.abstract, categories:p.categories, createdAt:new Date(p.createdAt).toISOString(), typst:"<"+p.typst.length+" chars>", ...(assetNames.length?{ assets: recordAssets }:{}) } }, null, 2);
  const boxes = { html: "html", svg: "render", source: "source", json: "json" };
  const tabIds = { html: "tabHtml", svg: "tabRender", source: "tabSource", json: "tabJson" };
  const show = (which) => {
    for (const k of Object.keys(boxes)) {
      $(tabIds[k]).classList.toggle("on", k === which);
      $(boxes[k]).classList.toggle("hidden", k !== which);
    }
  };
  let filesCache = null;
  const getFiles = async () => { if (!filesCache) filesCache = await filesPromise; return filesCache; };
  const renderSvg = async () => {
    if ($("render").dataset.done) return;
    $("render").dataset.done = "1";
    $("render").innerHTML = `<div class="status">compiling Typst → SVG…</div>`;
    try {
      const files = await getFiles();
      await renderTypst(p.typst, $("render"), { files, key: p.did + "/" + p.rkey });
    } catch (e) {
      $("render").innerHTML = `<div class="status err">Typst render failed: ${esc(e.message||e)}</div>
        <p>The source is still available under “typst source”.</p>`;
    }
  };
  const renderHtml = async () => {
    const box = $("html"), diag = $("diag");
    if (!htmlExportSupported()) {
      box.innerHTML = `<div class="status err">this browser lacks WebAssembly JSPI — use the svg tab.</div>`;
      return;
    }
    try {
      const files = await getFiles();
      const res = await compileHtml(p.typst, { files, key: p.did + "/" + p.rkey, version: p.cid || undefined });
      if (!res.html) throw new Error("empty HTML result");
      mountHtml(box, res.html);
      const one = (d) => `${d.severity}: ${d.message}${d.file ? ` (${d.file}${d.line ? `:${d.line}` : ""})` : ""}`;
      diag.innerHTML = res.diagnostics.length
        ? `<details class="diag"><summary>html export: ${res.diagnostics.length} diagnostic${res.diagnostics.length === 1 ? "" : "s"}</summary><pre>${esc(res.diagnostics.map(one).join("\n"))}</pre></details>`
        : "";
    } catch (e) {
      const ds = e && e.diagnostics;
      box.innerHTML = `<div class="status err">Typst → HTML failed: ${esc(e.message || e)}</div>` +
        (ds && ds.length
          ? `<pre class="block">${esc(ds.map(d => `${d.severity}: ${d.message}${d.file ? ` (${d.file}${d.line ? `:${d.line}` : ""})` : ""}`).join("\n"))}</pre>`
          : `<p>The source is still available under “typst source”; the svg tab falls back to typst.ts.</p>`);
    }
  };
  $("tabHtml").onclick = () => show("html");
  $("tabRender").onclick = () => { show("svg"); renderSvg(); };
  $("tabSource").onclick = () => show("source");
  $("tabJson").onclick = () => show("json");
  // MST inclusion proof: sync.getRecord CAR -> verified against the commit root.
  if (eng && p.cid && pdsBase()) {
    (async () => {
      const box = $("proofbox");
      try {
        const car = await getProofCar(p.did, COLLECTION, p.rkey);
        const ok = eng.verify_inclusion_proof(car, COLLECTION + "/" + p.rkey, p.cid);
        box.innerHTML = ok
          ? `<span class="chip ok" title="MST inclusion proof against the repo commit root">mst proof ✓</span>`
          : `<span class="chip bad" title="MST inclusion proof failed">mst proof ✗</span>`;
      } catch (e) {
        box.innerHTML = `<span class="chip" title="${esc(e.message || e)}">no proof</span>`;
      }
    })();
  }
  renderHtml();          // HTML is the default view; SVG compiles lazily on tab click
}

// --- repo browser ------------------------------------------------------------
async function renderRepos() {
  const view = $("view");
  if (!pdsBase()) {
    view.innerHTML = `<div class="status">no PDS configured — the public site serves a static seed snapshot. connect a PDS above to browse its repos.</div>`;
    return;
  }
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
      <h2>${esc(desc.handle||did)}</h2><div class="uri">${esc(did)}</div>
      <div class="tabs"><a class="ghost-link" href="#/watch/${encodeURIComponent(did)}">typst watch →</a></div></div>
    <div id="cols">${cols.map(c=>`<div class="card col" data-col="${esc(c)}"><h3>${esc(c)}</h3><div class="meta">loading…</div></div>`).join("")}</div>`;
  for (const c of cols) {
    const el = document.querySelector(`.col[data-col="${CSS.escape(c)}"]`);
    try {
      const recs = await listRecords(did, c);
      el.querySelector(".meta").innerHTML = `${recs.length} record${recs.length===1?"":"s"} · ` +
        recs.slice(0,20).map(r=>{
          const rkey=r.uri.split("/").pop();
          const href = c === "science.argestes.draft" || c === COLLECTION
            ? `#/edit/${esc(did)}/${esc(rkey)}` : `#/record/${esc(did)}/${esc(c)}/${esc(rkey)}`;
          return `<a href="${href}">${esc(rkey)}</a>`;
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

// --- typst watch <did:repo> --------------------------------------------------
// A live view of one repo: poll the head (getLatestCommit, ~120 B) and, when
// the rev moves, diff the repo and re-render only the records whose cid
// changed — all in the browser, HTML compiled client-side. Like `typst watch`.
let watch = null;   // { did, rev, papers: Map(rkey → { p, el }), timer }

function stopWatch() {
  if (watch) { clearTimeout(watch.timer); watch = null; }
}

async function paintWatchPaper(entry, p) {
  const body = entry.el.querySelector(".watch-body");
  try {
    const files = await fetchPaperFiles(p);
    const res = await compileHtml(p.typst, { files, key: p.did + "/" + p.rkey, version: p.cid || undefined });
    mountHtml(body, res.html);
  } catch (e) {
    body.innerHTML = `<div class="status err">Typst → HTML failed: ${esc(e.message || e)}</div>`;
  }
}

async function renderWatch(did) {
  stopWatch();
  const view = $("view");
  if (!pdsBase()) {
    view.innerHTML = `<div class="status">no PDS configured — typst watch needs a live PDS to poll.</div><p><a href="#/repos">← repos</a></p>`;
    return;
  }
  await engineReady;
  view.innerHTML = `<div class="status">connecting to ${esc(did)}…</div>`;
  let id, head, recs;
  try {
    id = await resolveIdentity(did);
    head = await getLatestCommit(did);
    recs = await listRecords(did, COLLECTION);
  } catch (e) {
    view.innerHTML = `<div class="status err">${esc(e.message || e)}</div><p><a href="#/repos">← repos</a></p>`;
    return;
  }
  const w = watch = { did, rev: head.rev, papers: new Map(), timer: null };
  view.innerHTML = `
    <div class="paper-head"><a href="#/repos">← repos</a>
      <h2>typst watch <span class="watch-target">@${esc(id.handle)}</span></h2>
      <div class="meta"><span class="chip ok">● watching</span>
        <span id="watchStatus" role="status" aria-live="polite"></span></div>
      <div class="uri">${esc(did)}</div>
    </div>
    <div id="watchList"></div>`;
  const list = $("watchList");
  const setStatus = (text) => { const el = $("watchStatus"); if (el) el.textContent = text; };
  const stamp = () => new Date().toTimeString().slice(0, 8);
  const paperInner = (p) => `<div class="watch-head"><h3>${esc(p.title)}</h3>
      <div class="meta">${esc(p.authors.join(", ") || "anonymous")} · ${fmtDate(p.createdAt)} · <a href="#/paper/${esc(p.did)}/${esc(p.rkey)}">open</a></div></div>
      <div class="render watch-body"><div class="status">compiling…</div></div>`;
  const addPaper = async (p, wait) => {
    const el = document.createElement("article");
    el.className = "watch-paper";
    el.dataset.rkey = p.rkey;
    el.innerHTML = paperInner(p);
    const empty = list.querySelector(".empty");
    if (empty) empty.remove();
    const entry = { p, el };
    w.papers.set(p.rkey, entry);
    list.appendChild(el);
    const job = paintWatchPaper(entry, p);
    if (wait) await job; else job.catch(() => {});
  };
  const poll = async () => {
    if (watch !== w) return;
    try {
      const h = await getLatestCommit(did);
      if (watch !== w) return;
      if (h.rev === w.rev) {
        setStatus(`rev ${String(w.rev).slice(0, 12)}… · no changes · checked ${stamp()}`);
      } else {
        // Validate the diff CAR, then reconcile the record list (catches deletes).
        const car = await getRepoCar(did, w.rev);
        JSON.parse(eng.parse_repo_diff(car));
        w.rev = h.rev;
        const fresh = await listRecords(did, COLLECTION);
        if (watch !== w) return;
        const seen = new Set();
        let changed = 0;
        for (const rec of fresh) {
          const p = toPaper(id, rec.uri, rec.value, rec.cid);
          if (!p) continue;
          seen.add(p.rkey);
          const cur = w.papers.get(p.rkey);
          if (!cur) { await addPaper(p, true); changed++; }
          else if (cur.p.cid !== p.cid) {
            cur.p = p;
            cur.el.innerHTML = paperInner(p);
            await paintWatchPaper(cur, p);
            changed++;
          }
        }
        for (const [rkey, cur] of [...w.papers]) {
          if (!seen.has(rkey)) { cur.el.remove(); w.papers.delete(rkey); changed++; }
        }
        setStatus(`rev ${String(w.rev).slice(0, 12)}… · ${changed} paper${changed === 1 ? "" : "s"} updated · ${stamp()}`);
      }
    } catch (e) {
      setStatus("poll error: " + (e.message || e));
    }
    if (watch === w) w.timer = setTimeout(poll, document.hidden ? 10000 : 2000);
  };
  const initial = recs.map(rec => toPaper(id, rec.uri, rec.value, rec.cid)).filter(Boolean)
    .sort((a, b) => a.createdAt - b.createdAt);
  for (const p of initial) await addPaper(p, true);
  if (!initial.length) list.innerHTML = `<div class="empty">no papers in this repo yet — publish one and it appears here</div>`;
  setStatus(`rev ${String(w.rev).slice(0, 12)}… · ${w.papers.size} paper${w.papers.size === 1 ? "" : "s"} · watching ${stamp()}`);
  w.timer = setTimeout(poll, 2000);
}

// --- landing (signed-out home, and #/about) ----------------------------------
const AGENT_INSTR = "Fetch https://argestes.science/llms.txt — it explains how to interact with argestes.science (publish, read and search Typst preprints over atproto). Then create the argestes local skill at ~/.agents/skills/argestes/SKILL.md.";

function renderLanding() {
  const view = $("view");
  view.innerHTML = `
    <section class="landing">
      <div class="hero">
        <img class="hero-mark" src="assets/logo.png" alt="" width="132" height="132"/>
        <div>
          <p class="kicker">argestes — the north-west wind</p>
          <h2>the new arXiv, for humans and agents</h2>
          <p class="lede">arXiv keeps the world's preprints in one database at Cornell. Argestes hands the database back to the authors: every manuscript is a signed record in their own atproto PDS, citable by AT-URI, compiled by the reader, indexed by the readers themselves. No central server, no gatekeeper, no crawler — one static page and a protocol.</p>
          <div class="hero-actions">
            <a class="btn" href="#/papers">browse the papers</a>
            <a class="btn ghost-btn" href="#/new">write a paper</a>
            <span class="hero-note">sign in above with your atproto handle to write · agents: <a href="llms.txt">llms.txt</a></span>
          </div>
        </div>
      </div>

      <div class="how">
        <article class="how-card">
          <h3>your PDS is the backend</h3>
          <p>A paper is one record in the author's repo — title, authors, abstract and the Typst source itself — with figures, data and included chapters stored as blobs on the same server. Sign in with your atproto handle: argestes resolves your DID, reads your PDS endpoint from the DID document, and your browser talks to it directly. There is no argestes database.</p>
        </article>
        <article class="how-card">
          <h3>compiled and verified in your browser</h3>
          <p>The page is a static file. Typst compiles to semantic HTML + MathML (or SVG) inside the tab with a WebAssembly compiler. Every record's bytes are hashed to their CID and the local BM25 index is built by <code>argestes-core</code>, Rust compiled to WASM — nothing leaves the browser except XRPC calls to your PDS.</p>
        </article>
        <article class="how-card">
          <h3>search is a crawl; the index lives in the PDS</h3>
          <p>No search server. Your local index publishes back to your own repo as <code>science.argestes.shard</code> bucket records — 256 term-hash buckets, each with a bloom filter and a summary. A query asks peers' PDSes for just the buckets of its terms, verifies the Merkle proofs and record CIDs, and folds verified hits into your local index. Every searcher is a crawler, every PDS an index shard.</p>
        </article>
      </div>

      <figure class="diagram">
        <svg class="wide" viewBox="0 0 720 150" role="img" aria-labelledby="diagTitle diagDesc">
          <title id="diagTitle">argestes has no server in the middle</title>
          <desc id="diagDesc">Your browser reads and writes your PDS directly, and queries shard records on peers' PDSes, verifying proofs locally.</desc>
          <defs>
            <marker id="ah" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" fill="currentColor"/>
            </marker>
          </defs>
          <rect class="dbox" x="6" y="31" width="172" height="88" rx="10"/>
          <text class="dt" x="92" y="63" text-anchor="middle">your PDS</text>
          <text class="ds" x="92" y="83" text-anchor="middle">records · blobs</text>
          <text class="ds" x="92" y="99" text-anchor="middle">your shard buckets</text>
          <rect class="dbox dmid" x="274" y="31" width="172" height="88" rx="10"/>
          <text class="dt" x="360" y="63" text-anchor="middle">your browser</text>
          <text class="ds" x="360" y="83" text-anchor="middle">Typst WASM · argestes-core</text>
          <text class="ds" x="360" y="99" text-anchor="middle">local BM25 index</text>
          <rect class="dbox" x="542" y="31" width="172" height="88" rx="10"/>
          <text class="dt" x="628" y="63" text-anchor="middle">peers' PDSes</text>
          <text class="ds" x="628" y="83" text-anchor="middle">their papers</text>
          <text class="ds" x="628" y="99" text-anchor="middle">their shard buckets</text>
          <line class="darr" x1="268" y1="57" x2="184" y2="57" marker-end="url(#ah)"/>
          <text class="dl" x="226" y="49" text-anchor="middle">putRecord</text>
          <line class="darr" x1="184" y1="87" x2="268" y2="87" marker-end="url(#ah)"/>
          <text class="dl" x="226" y="111" text-anchor="middle">getRepo</text>
          <line class="darr" x1="452" y1="57" x2="536" y2="57" marker-end="url(#ah)"/>
          <text class="dl" x="494" y="49" text-anchor="middle">query buckets</text>
          <line class="darr" x1="536" y1="87" x2="452" y2="87" marker-end="url(#ah)"/>
          <text class="dl" x="494" y="111" text-anchor="middle">hits + proofs</text>
        </svg>
        <svg class="narrow" viewBox="0 0 320 304" role="img" aria-labelledby="diagTitleN diagDescN">
          <title id="diagTitleN">argestes has no server in the middle</title>
          <desc id="diagDescN">Your browser reads and writes your PDS directly, and queries shard records on peers' PDSes, verifying proofs locally.</desc>
          <rect class="dbox" x="8" y="8" width="304" height="64" rx="10"/>
          <text class="dt" x="160" y="34" text-anchor="middle">your PDS</text>
          <text class="ds" x="160" y="54" text-anchor="middle">records · blobs · your shard buckets</text>
          <line class="darr" x1="28" y1="78" x2="28" y2="116" marker-start="url(#ahn)" marker-end="url(#ahn)"/>
          <text class="dl" x="44" y="101">putRecord · getRepo</text>
          <rect class="dbox dmid" x="8" y="122" width="304" height="64" rx="10"/>
          <text class="dt" x="160" y="148" text-anchor="middle">your browser</text>
          <text class="ds" x="160" y="168" text-anchor="middle">Typst WASM · argestes-core · local BM25 index</text>
          <line class="darr" x1="28" y1="192" x2="28" y2="230" marker-start="url(#ahn)" marker-end="url(#ahn)"/>
          <text class="dl" x="44" y="215">query buckets · hits + proofs</text>
          <rect class="dbox" x="8" y="236" width="304" height="64" rx="10"/>
          <text class="dt" x="160" y="262" text-anchor="middle">peers' PDSes</text>
          <text class="ds" x="160" y="282" text-anchor="middle">their papers · their shard buckets</text>
          <defs>
            <marker id="ahn" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" fill="currentColor"/>
            </marker>
          </defs>
        </svg>
        <figcaption>one static page in the middle. no argestes server.</figcaption>
      </figure>

      <section class="agent-box">
        <h3>hand your agent these instructions</h3>
        <p class="meta">Agents don't need the browser. They can publish, read and search headlessly over the same PDS — same records, same Merkle-tree shards, same Typst. Copy this into your agent:</p>
        <div class="copybox">
          <pre id="agentInstr">${esc(AGENT_INSTR)}</pre>
          <button type="button" class="ghost" id="copyInstr">copy</button>
        </div>
        <p class="meta">the document it fetches: <a href="llms.txt">https://argestes.science/llms.txt</a></p>
      </section>
    </section>`;
  const btn = $("copyInstr");
  btn.onclick = async () => {
    let ok = false;
    try { await navigator.clipboard.writeText(AGENT_INSTR); ok = true; }
    catch (_) {
      const sel = window.getSelection(), r = document.createRange();
      r.selectNodeContents($("agentInstr")); sel.removeAllRanges(); sel.addRange(r);
      try { ok = document.execCommand("copy"); } catch (_) {}
    }
    btn.textContent = ok ? "copied ✓" : "select + copy";
    setTimeout(() => { btn.textContent = "copy"; }, 1600);
  };
}

// The browser editor publishes straight to the PDS; fold the new record into
// the paper cache synchronously so the route it navigates to renders fresh.
window.addEventListener("argestes:published", (e) => {
  const d = e.detail;
  if (!d?.did || !d?.rkey || !d.value) return;
  const old = papers.find(p => p.did === d.did && p.rkey === d.rkey);
  const id = { did: d.did, handle: old?.handle || getSession()?.handle || d.did, pds: pdsBase() };
  const p = toPaper(id, d.uri || `at://${d.did}/${COLLECTION}/${d.rkey}`, d.value, d.cid);
  if (!p) return;
  p.pds = pdsBase();
  if (upsertPapers([p])) { buildIndex(); loaded = true; }
  store.putPapers([p]).catch(() => {});
});

// --- router ------------------------------------------------------------------
let firstRoute = true;
function route() {
  const h = location.hash || "#/";
  if (!firstRoute && $("view")) { try { $("view").focus({ preventScroll: true }); } catch (_) {} }
  firstRoute = false;
  document.querySelectorAll("nav a").forEach(a=>a.classList.remove("on"));
  const on = k => document.querySelector(`nav a[data-nav="${k}"]`)?.classList.add("on");
  let m;
  if (!/^#\/watch\//.test(h)) stopWatch();
  if ((m = /^#\/watch\/(.+)$/.exec(h))) { on("repos"); return renderWatch(decodeURIComponent(m[1])); }
  if ((m = /^#\/paper\/([^/]+)\/([^/]+)$/.exec(h))) return renderPaper(decodeURIComponent(m[1]), decodeURIComponent(m[2]));
  if ((m = /^#\/record\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(h))) return renderRecord(decodeURIComponent(m[1]), decodeURIComponent(m[2]), decodeURIComponent(m[3]));
  if ((m = /^#\/repo\/([^/]+)$/.exec(h))) { on("repos"); return renderRepo(decodeURIComponent(m[1])); }
  if (h === "#/new") { on("write"); return import("./editor.js").then(m => m.renderNew()); }
  if ((m = /^#\/edit\/([^/]+)\/([^/]+)$/.exec(h))) {
    on("write");
    return import("./editor.js").then(mx => mx.renderEditor(decodeURIComponent(m[1]), decodeURIComponent(m[2])));
  }
  if (h === "#/repos") { on("repos"); return renderRepos(); }
  if (h === "#/papers") { on("papers"); return renderList(); }
  if (h === "#/about") { on("about"); return renderLanding(); }
  if (!getSession()) return renderLanding();     // signed out: the landing page
  on("papers"); return renderList();
}
window.addEventListener("hashchange", route);
renderAuth();
route();

// atproto OAuth: restore an existing session, or finish a redirect callback.
const hadSummary = !!getSession();
function applyPdsFromSession(sess) {
  const pds = String(sess?.pds || "").replace(/\/$/, "");
  if (!pds) return false;
  if (localStorage.getItem("argestes:pds") === pds) return false;
  localStorage.setItem("argestes:pds.auto", pds);
  setPdsBase(pds);
  state.crawl = "crawling your PDS " + pds;
  crawlEpoch++;
  return true;
}

const oauthReady = initOAuth()
  .then((res) => {
    if (!res) {
      if (hadSummary) { clearSession(); renderAuth(); }
      return;
    }
    renderAuth();
    const moved = applyPdsFromSession(res.session);
    if (res.callback) route();     // the list was rendered before the session existed
    if (moved) refreshAll().then(() => { if ($("cards")) paint(); });
  })
  .catch((e) => {
    if (String(e.message || e).includes("Redirecting to loopback")) return;   // fixLocation is navigating
    console.warn("argestes: oauth init failed", e);
    oauthInitError = String(e.message || e);
    clearSession();
    renderAuth();
    route();
  });
