// draft.js — the paper/draft record model for the browser editor.
//
// A draft is a PUBLIC record in `science.argestes.draft` on the author's own
// PDS, the same shape as a paper (title/authors/abstract/categories/typst/
// assets) plus `paperRkey` when it is an edit of a published paper. The UI
// says plainly that drafts are world-readable records; nothing is hidden by
// the server because there is no server. Asset bytes are uploaded with
// `uploadBlob` and named in the record's assets map exactly the way the CLI
// publishes. Publish copies the draft into `net.bisks.protoxiv.paper` and
// deletes the draft; discard just deletes the draft record and the PDS
// reclaims the blobs it no longer references (cocoon refcounts blobs).
import {
  NSID, COLLECTION, uploadBlob, putRecord, deleteRecord, getRecord, getBlob,
  describeServerPds, normAssets, resolveIdentity,
} from "./pds.js";
import { tid } from "./tid.js";

export const DRAFT = NSID.draft;
export const MAIN = "main.typ";

const TEXT_EXT = new Set([
  ".typ", ".txt", ".csv", ".tsv", ".json", ".yaml", ".yml", ".md", ".bib",
  ".toml", ".py", ".rs", ".js", ".css", ".html", ".xml", ".svg",
]);
const MIME_BY_EXT = {
  ".typ": "text/vnd.typst", ".txt": "text/plain", ".csv": "text/csv",
  ".tsv": "text/tab-separated-values", ".json": "application/json",
  ".md": "text/markdown", ".bib": "text/x-bibtex", ".yaml": "text/yaml",
  ".yml": "text/yaml", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".pdf": "application/pdf",
};

const extOf = (p) => { const i = String(p).lastIndexOf("."); return i < 0 ? "" : String(p).slice(i).toLowerCase(); };
export const isTextPath = (p) => TEXT_EXT.has(extOf(p));

export function mimeFor(path, given) {
  const ext = extOf(path);
  if (ext === ".typ") return "text/vnd.typst";          // browsers do not know .typ
  const hint = String(given || "").split(";")[0].trim().toLowerCase();
  if (hint && hint !== "application/octet-stream") return hint;
  return MIME_BY_EXT[ext] || (isTextPath(path) ? "text/plain" : "application/octet-stream");
}

export function newDoc(did) {
  return {
    did, draftRkey: tid(), paperRkey: null, baseCid: null, exists: false, pds: "",
    title: "", authors: [], abstract: "", categories: [],
    createdAt: new Date().toISOString(),
    files: {
      [MAIN]: { path: MAIN, kind: "text", text: "", dirty: false, cid: null, mimeType: "text/vnd.typst", size: 0, loaded: true },
    },
    dirty: false,
  };
}

export function docFromRecord(did, uri, cid, value, opts = {}) {
  const files = {
    [MAIN]: { path: MAIN, kind: "text", text: String(value.typst || ""), dirty: false, cid: null, mimeType: "text/vnd.typst", size: 0, loaded: true },
  };
  for (const [path, a] of Object.entries(normAssets(value.assets))) {
    if (path === MAIN) continue;
    if (a.kind === "blob") {
      files[path] = {
        path, kind: isTextPath(path) ? "text" : "binary", text: null, bytes: null, loaded: false,
        cid: a.cid, mimeType: a.mimeType, size: a.size, dirty: false,
      };
    } else {
      files[path] = { path, kind: "url", url: a.url, mimeType: a.mimeType || "", size: 0, loaded: false, dirty: false };
    }
  }
  return {
    did, draftRkey: opts.draftRkey, paperRkey: opts.paperRkey ?? null,
    baseCid: opts.baseCid ?? null, exists: !!opts.exists, pds: "",
    title: typeof value.title === "string" ? value.title : "",
    authors: Array.isArray(value.authors) ? value.authors.filter(a => typeof a === "string") : [],
    abstract: typeof value.abstract === "string" ? value.abstract : "",
    categories: Array.isArray(value.categories) ? value.categories.filter(c => typeof c === "string") : [],
    createdAt: typeof value.createdAt === "string" ? value.createdAt : new Date().toISOString(),
    files, dirty: false,
  };
}

// Open what `did/rkey` names: a draft record, its deterministic
// `draft-<paperRkey>` draft, a published paper (seeded as a new draft copy),
// or a fresh TID rkey not saved yet (reload of #/new before the first save).
export async function open(did, rkey) {
  const tryDraft = async (k) => {
    try { return { k, rec: await getRecord(did, DRAFT, k) }; } catch (_) { return null; }
  };
  const d = (await tryDraft(rkey)) || (await tryDraft(`draft-${rkey}`));
  if (d && d.rec?.value) {
    return docFromRecord(did, d.rec.uri, d.rec.cid, d.rec.value, {
      draftRkey: d.k, paperRkey: d.rec.value.paperRkey ?? null, baseCid: d.rec.cid, exists: true,
    });
  }
  let paper = null;
  try { paper = await getRecord(did, COLLECTION, rkey); } catch (_) {}
  if (paper?.value) {
    return docFromRecord(did, paper.uri, paper.cid, paper.value, {
      draftRkey: `draft-${rkey}`, paperRkey: rkey, baseCid: null, exists: false,
    });
  }
  if (/^[a-z2-7]{13}$/.test(String(rkey))) {
    const doc = newDoc(did);
    doc.draftRkey = rkey;
    return doc;
  }
  throw new Error(`no draft or paper at ${did}/${rkey}`);
}

// Re-read the saved draft (conflict "reload from PDS").
export async function reload(doc) {
  const rec = await getRecord(doc.did, DRAFT, doc.draftRkey);
  const fresh = docFromRecord(doc.did, rec.uri, rec.cid, rec.value, {
    draftRkey: doc.draftRkey, paperRkey: rec.value?.paperRkey ?? doc.paperRkey,
    baseCid: rec.cid, exists: true,
  });
  await hydrate(fresh);
  return fresh;
}

// Fetch blob bytes into the doc (text assets decoded to text, binaries kept
// as Uint8Array for the preview + image tabs).
export async function hydrate(doc, { onStatus } = {}) {
  const jobs = Object.entries(doc.files).filter(([p, f]) => p !== MAIN && f.kind !== "url" && !f.loaded);
  await Promise.all(jobs.map(async ([path, f]) => {
    try {
      onStatus?.(`fetching ${path}…`);
      const bytes = await getBlob(doc.did, f.cid);
      if (f.kind === "text") f.text = new TextDecoder().decode(bytes);
      else f.bytes = bytes;
      if (!f.size) f.size = bytes.length;
      f.loaded = true;
    } catch (e) {
      f.loaded = false;
      f.error = String(e.message || e);
    }
  }));
  return jobs.length;
}

export function buildRecord(doc, collection) {
  const assets = {};
  for (const [path, f] of Object.entries(doc.files)) {
    if (path === MAIN) continue;
    if (f.kind === "url") {
      assets[path] = { url: f.url, ...(f.mimeType ? { mimeType: f.mimeType } : {}) };
      continue;
    }
    if (!f.cid) continue;
    assets[path] = { "$type": "blob", ref: { "$link": f.cid }, mimeType: f.mimeType || mimeFor(path), size: f.size || 0 };
  }
  const rec = {
    "$type": collection,
    title: doc.title || "",
    authors: doc.authors || [],
    abstract: doc.abstract || "",
    categories: doc.categories || [],
    typst: doc.files[MAIN]?.text ?? "",
    createdAt: doc.createdAt,
  };
  if (collection === DRAFT && doc.paperRkey) rec.paperRkey = doc.paperRkey;
  if (Object.keys(assets).length) rec.assets = assets;
  return rec;
}

// Upload every asset whose bytes are new/changed, then write the draft record
// with swapRecord = the cid we loaded (null on create → create-only). The
// record write and the uploads belong together: a blob the record names gets
// a refcount, so a later deleteRecord reclaims it.
export async function saveDraft(session, doc, { force = false, onStatus } = {}) {
  let limit = null;
  try {
    const pds = doc.pds || (await resolveIdentity(doc.did)).pds;
    const d = await describeServerPds(pds);
    limit = d.blobUploadLimit ?? null;
  } catch (_) {}

  const uploaded = [];
  for (const [path, f] of Object.entries(doc.files)) {
    if (path === MAIN || f.kind === "url") continue;
    if (!f.dirty && f.cid) continue;
    let bytes;
    if (f.kind === "text") bytes = new TextEncoder().encode(f.text ?? "");
    else {
      bytes = f.bytes;
      if (!bytes) { onStatus?.(`no bytes for ${path} — skipped`); continue; }
    }
    if (limit && bytes.length > limit) throw new Error(`${path} is ${bytes.length} B — this PDS caps blobs at ${limit} B`);
    onStatus?.(`uploading ${path} (${bytes.length} B)…`);
    const mime = mimeFor(path, f.mimeType);
    const blob = await uploadBlob(session, bytes, mime);
    f.cid = blob?.ref?.$link || String(blob?.ref || "");
    f.mimeType = blob?.mimeType || mime;
    f.size = blob?.size ?? bytes.length;
    if (f.kind === "binary") f.bytes = bytes;
    uploaded.push(f);
  }

  const rec = buildRecord(doc, DRAFT);
  onStatus?.(doc.exists ? "saving draft…" : "creating draft…");
  const swapRecord = force ? undefined : (doc.exists ? doc.baseCid : null);
  const res = await putRecord(session, DRAFT, doc.draftRkey, rec, { swapRecord });
  for (const f of uploaded) f.dirty = false;
  doc.exists = true;
  doc.baseCid = res.cid;
  doc.dirty = false;
  return res;
}

// Publish: save the draft (uploads + refcount), write the paper record
// (create-only for a new paper, swapRecord against the current cid when
// editing), then delete the draft. The paper keeps the draft's rkey when the
// draft was a new paper.
export async function publishDoc(session, doc, { onStatus } = {}) {
  if (!String(doc.title || "").trim()) throw new Error("add a title before publishing");
  await saveDraft(session, doc, { onStatus });
  const paperRkey = doc.paperRkey || doc.draftRkey;
  let swapRecord = null;
  if (doc.paperRkey) {
    const cur = await getRecord(doc.did, COLLECTION, doc.paperRkey);
    swapRecord = cur.cid;
  }
  onStatus?.("writing the paper record…");
  const rec = buildRecord(doc, COLLECTION);
  const res = await putRecord(session, COLLECTION, paperRkey, rec, { swapRecord });
  try { await deleteRecord(session, DRAFT, doc.draftRkey); } catch (e) { console.warn("argestes: draft delete failed", e); }
  return { uri: res.uri || `at://${doc.did}/${COLLECTION}/${paperRkey}`, cid: res.cid, paperRkey, record: rec };
}

export async function discardDoc(session, doc, { onStatus } = {}) {
  if (!doc.exists) return false;
  onStatus?.("deleting draft…");
  await deleteRecord(session, DRAFT, doc.draftRkey);
  return true;
}
