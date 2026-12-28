// pds.js — talk to a PDS. Local-first: discovery via the configured PDS's
// sync.listRepos; identity via plc.directory with a fallback to the configured
// PDS so it keeps working offline; sign-in via atproto OAuth (lib/oauth.js):
// a session summary lives in localStorage, the DPoP-bound tokens in IndexedDB.
// Collections. The paper collection is bisks.net's namespace (protoxiv) — we
// read/write it for interop. argestes' own records live under argestes.science.
export const NSID = {
  paper: "net.bisks.protoxiv.paper",
  shard: "science.argestes.shard",
  witness: "science.argestes.witness",
  peer: "science.argestes.peer",
  draft: "science.argestes.draft",
};
export const COLLECTION = NSID.paper;
const PLC = "https://plc.directory";

// Default PDS follows the page host so the viewer works off-box (0.0.0.0
// serve). On an https page there is no reachable default: the public site is
// static (no PDS on the box), so "" selects the bundled seed snapshot
// (lib/seed.js) instead of mounting a mixed-content http:// request.
export function pdsBase() {
  const def = location.protocol === "https:" ? "" : `http://${location.hostname}:2583`;
  return (localStorage.getItem("argestes:pds") || def).replace(/\/$/, "");
}
// DID docs from the dev PDS point at localhost; rewrite to the page host when
// viewing from another machine on http. On https that dev PDS is unreachable
// (mixed content), so localize yields "" and callers fail without a request.
function localize(url) {
  const dev = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.exec(url);
  if (!dev) return url;
  if (location.hostname === "localhost" || location.hostname === "127.0.0.1") return url;
  if (location.protocol === "https:") return "";
  return url.replace(/^(https?:\/\/)(localhost|127\.0\.0\.1)(:\d+)?/, `$1${location.hostname}$3`);
}
export function setPdsBase(u) { localStorage.setItem("argestes:pds", u.replace(/\/$/, "")); }

async function getJson(url) {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

const idCache = new Map();
export async function resolveIdentity(did) {
  if (idCache.has(did)) return idCache.get(did);
  const p = (async () => {
    try {
      let doc = null;
      if (did.startsWith("did:plc:")) doc = await getJson(`${PLC}/${did}`);
      else if (did.startsWith("did:web:")) {
        const host = did.slice(8).replace(/%3A/g, ":").replace(/:/g, "/");
        doc = await getJson(`https://${host}/.well-known/did.json`);
      }
      const svc = (doc?.service || []).find(s => s.id === "#atproto_pds" || s.type === "AtprotoPersonalDataServer");
      const aka = (doc?.alsoKnownAs || []).find(a => typeof a === "string" && a.startsWith("at://"));
      return { did, pds: localize((svc?.serviceEndpoint || pdsBase()).replace(/\/$/, "")), handle: aka ? aka.slice(5) : did };
    } catch (_) {
      return { did, pds: pdsBase(), handle: did };
    }
  })();
  idCache.set(did, p);
  return p;
}

export async function listRepos() {
  const out = []; let cursor;
  do {
    const q = new URLSearchParams({ limit: "100" });
    if (cursor) q.set("cursor", cursor);
    const d = await getJson(`${pdsBase()}/xrpc/com.atproto.sync.listRepos?${q}`);
    out.push(...(d.repos || [])); cursor = d.cursor;
  } while (cursor);
  return out;
}

export async function describeServerPds(pds) {
  return getJson(`${String(pds).replace(/\/$/, "")}/xrpc/com.atproto.server.describeServer`);
}

export async function describeRepo(did) {
  const id = await resolveIdentity(did);
  return getJson(`${id.pds}/xrpc/com.atproto.repo.describeRepo?repo=${encodeURIComponent(did)}`);
}

export async function listRecords(did, collection) {
  const id = await resolveIdentity(did);
  const out = []; let cursor;
  do {
    const q = new URLSearchParams({ repo: did, collection, limit: "100" });
    if (cursor) q.set("cursor", cursor);
    const d = await getJson(`${id.pds}/xrpc/com.atproto.repo.listRecords?${q}`);
    out.push(...(d.records || [])); cursor = d.cursor;
  } while (cursor);
  return out;
}

export async function getRecord(did, collection, rkey) {
  const id = await resolveIdentity(did);
  const q = new URLSearchParams({ repo: did, collection, rkey });
  return getJson(`${id.pds}/xrpc/com.atproto.repo.getRecord?${q}`);
}

// Head of a repo: {cid, rev} (~120 B). Cheap freshness check.
export async function getLatestCommit(did) {
  const id = await resolveIdentity(did);
  return getJson(`${id.pds}/xrpc/com.atproto.sync.getLatestCommit?did=${encodeURIComponent(did)}`);
}

// Repo CAR: full repo, or the diff since `since` rev (`?since=`). Blocks are
// hash-checked against their CIDs by the WASM engine (parse_repo_diff).
export async function getRepoCar(did, since) {
  const id = await resolveIdentity(did);
  const q = new URLSearchParams({ did });
  if (since) q.set("since", since);
  const res = await fetch(`${id.pds}/xrpc/com.atproto.sync.getRepo?${q}`);
  if (!res.ok) throw new Error(`${res.status} getRepo ${String(did).slice(0, 24)}…`);
  return new Uint8Array(await res.arrayBuffer());
}

// MST proof CAR for a record: com.atproto.sync.getRecord returns the commit +
// the MST path + the record block. Verified in the WASM engine.
export async function getProofCar(did, collection, rkey) {
  const id = await resolveIdentity(did);
  const q = new URLSearchParams({ did, collection, rkey });
  const res = await fetch(`${id.pds}/xrpc/com.atproto.sync.getRecord?${q}`);
  if (!res.ok) throw new Error(`${res.status} getRecord proof ${collection}/${rkey}`);
  return new Uint8Array(await res.arrayBuffer());
}

// --- authenticated writes (OAuth session) ------------------------------------
// The session's fetchHandler signs with a DPoP-bound token and resolves paths
// against the token audience (the user's PDS), refreshing the token as needed.
async function authFetch(session, path, init) {
  if (typeof session?.fetchHandler !== "function") throw new Error("session expired — sign in again");
  return session.fetchHandler(path, init);
}

export async function uploadBlob(session, bytes, mimeType) {
  const res = await authFetch(session, "/xrpc/com.atproto.repo.uploadBlob", {
    method: "POST",
    headers: { "Content-Type": mimeType },
    body: bytes,
  });
  if (!res.ok) throw new Error(`uploadBlob ${res.status} ${(await res.text().catch(() => "")).slice(0, 120)}`);
  return (await res.json()).blob;
}

// putRecord with optional optimistic concurrency: opts.swapRecord = the cid
// the caller expects to replace; null means "must not exist yet" (create-only);
// undefined = unconditional overwrite. A mismatch is an InvalidSwap error.
export async function putRecord(session, collection, rkey, record, opts = {}) {
  const body = { repo: session.did, collection, rkey, record };
  if (opts.swapRecord !== undefined) body.swapRecord = opts.swapRecord;
  const res = await authFetch(session, "/xrpc/com.atproto.repo.putRecord", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const err = new Error(`putRecord ${res.status} ${text.slice(0, 200)}`);
    err.status = res.status;
    try { const j = JSON.parse(text); err.code = j.error; err.message = `putRecord ${j.error || res.status}: ${j.message || ""}`.trim(); } catch (_) {}
    throw err;
  }
  return res.json();
}

export async function deleteRecord(session, collection, rkey) {
  const res = await authFetch(session, "/xrpc/com.atproto.repo.deleteRecord", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ repo: session.did, collection, rkey }),
  });
  if (!res.ok) throw new Error(`deleteRecord ${res.status}`);
  return res.json();
}

// Assets: path -> typed blob ({ref:{$link}, mimeType, size}) or external
// ({url}). Normalised to the compact shape the renderer fetches.
export function normAssets(a) {
  const out = {};
  if (!a || typeof a !== "object" || Array.isArray(a)) return out;
  for (const [path, v] of Object.entries(a)) {
    if (!v || typeof v !== "object") continue;
    if (v.ref && typeof v.ref.$link === "string") {
      out[path] = {
        kind: "blob", cid: v.ref.$link,
        mimeType: typeof v.mimeType === "string" ? v.mimeType : "",
        size: typeof v.size === "number" ? v.size : 0,
      };
    } else if (typeof v.url === "string") {
      out[path] = {
        kind: "url", url: v.url,
        mimeType: typeof v.mimeType === "string" ? v.mimeType : "",
      };
    }
  }
  return out;
}

// Blob bytes from the author's PDS by CID (unauthenticated sync API).
export async function getBlob(did, cid) {
  const id = await resolveIdentity(did);
  const q = new URLSearchParams({ did, cid });
  const res = await fetch(`${id.pds}/xrpc/com.atproto.sync.getBlob?${q}`);
  if (!res.ok) throw new Error(`${res.status} getBlob ${String(cid).slice(0, 16)}…`);
  return new Uint8Array(await res.arrayBuffer());
}

// Fetch one asset entry: a blob in the author's PDS, or an external URL.
export async function fetchAsset(did, entry) {
  if (entry.kind === "blob") return getBlob(did, entry.cid);
  const res = await fetch(entry.url);
  if (!res.ok) throw new Error(`${res.status} ${entry.url}`);
  return new Uint8Array(await res.arrayBuffer());
}

export function toPaper(identity, uri, value, cid) {
  if (!value || typeof value !== "object" || typeof value.title !== "string") return null;
  const rkey = uri.split("/").pop();
  const ms = Date.parse(value.createdAt || "");
  return {
    did: identity.did, handle: identity.handle, rkey, uri,
    title: value.title,
    authors: Array.isArray(value.authors) ? value.authors.filter(a => typeof a === "string") : [],
    abstract: typeof value.abstract === "string" ? value.abstract : "",
    categories: Array.isArray(value.categories) ? value.categories.filter(c => typeof c === "string") : [],
    typst: typeof value.typst === "string" ? value.typst : "",
    assets: normAssets(value.assets),
    createdAt: Number.isFinite(ms) ? ms : 0,
    cid: typeof cid === "string" ? cid : null,
    raw: value,
  };
}

// Every paper across every repo on the configured PDS.
export async function listPapers(onProgress) {
  const repos = await listRepos();
  const papers = [];
  for (const r of repos) {
    if (onProgress) onProgress(r.did);
    try {
      const id = await resolveIdentity(r.did);
      const recs = await listRecords(r.did, COLLECTION);
      for (const rec of recs) {
        const p = toPaper(id, rec.uri, rec.value, rec.cid);
        if (p) papers.push(p);
      }
    } catch (_) { /* repo may not hold the collection */ }
  }
  return papers.sort((a, b) => b.createdAt - a.createdAt);
}

// --- session (atproto OAuth; see lib/oauth.js) --------------------------------
const SESSION_KEY = "argestes:session";
let liveSession = null;   // OAuth-backed session, with fetchHandler (in memory only)

export function getSession() {
  if (liveSession) return liveSession;
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); }
  catch (_) { return null; }
}
// Summary survives reloads so the UI can paint signed-in before OAuth init
// restores the real session from IndexedDB.
export function setSession(sess) {
  liveSession = sess;
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ did: sess.did, handle: sess.handle || sess.did, pds: sess.pds || "" }));
  } catch (_) {}
}
export function clearSession() {
  liveSession = null;
  try { localStorage.removeItem(SESSION_KEY); } catch (_) {}
}

// Resolve a handle to {did, pds, handle}: ask the configured PDS, then the
// public AppView, then fall back to treating the input as a DID.
export async function resolveHandle(handleOrDid) {
  const h = String(handleOrDid || "").trim().replace(/^@/, "");
  if (h.startsWith("did:")) return resolveIdentity(h);
  for (const base of [pdsBase(), "https://public.api.bsky.app"].filter(Boolean)) {
    try {
      const d = await getJson(`${base}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(h)}`);
      if (d && d.did) return resolveIdentity(d.did);
    } catch (_) { /* try next */ }
  }
  throw new Error(`cannot resolve handle: ${h}`);
}
