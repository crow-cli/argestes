// store.js — local persistent store in IndexedDB (argests local-first memory).
// papers keyed by AT-URI (with record cid + raw value + pds), repo state keyed
// by DID ({did, rev, root, pds, lastCheck}), peers keyed by DID.
const DB = "argestes";
const VER = 3;
let opening = null;

function open() {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, VER);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("papers")) db.createObjectStore("papers", { keyPath: "uri" });
        if (!db.objectStoreNames.contains("repos")) db.createObjectStore("repos", { keyPath: "did" });
        if (!db.objectStoreNames.contains("peers")) db.createObjectStore("peers", { keyPath: "did" });
        if (!db.objectStoreNames.contains("shards")) db.createObjectStore("shards", { keyPath: "key" });
        if (!db.objectStoreNames.contains("workspace")) db.createObjectStore("workspace", { keyPath: "key" });
        if (!db.objectStoreNames.contains("buffers")) db.createObjectStore("buffers", { keyPath: "key" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return opening;
}

function txDone(tx) {
  return new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error);
  });
}

async function getOne(store, key) {
  const db = await open();
  return new Promise((res, rej) => {
    const r = db.transaction(store).objectStore(store).get(key);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function getAll(store) {
  const db = await open();
  return new Promise((res, rej) => {
    const r = db.transaction(store).objectStore(store).getAll();
    r.onsuccess = () => res(r.result || []);
    r.onerror = () => rej(r.error);
  });
}

async function putMany(store, values) {
  if (!values.length) return;
  const db = await open();
  const tx = db.transaction(store, "readwrite");
  const os = tx.objectStore(store);
  for (const v of values) os.put(v);
  return txDone(tx);
}

export const putPapers = (list) => putMany("papers", list);
export const putPeer = (p) => putMany("peers", [p]);
export const putRepoState = (s) => putMany("repos", [s]);
export const getPeers = () => getAll("peers");

// Verified shard blobs, keyed `${did}/${rkey}` → {key, blobCid, bytes, at}.
// Bytes are re-CID-checked on read, so a stale or corrupt row is ignored.
export const getShard = (key) => getOne("shards", key);
export const putShard = (s) => putMany("shards", [s]);
export const getRepoStates = () => getAll("repos");

// Papers cached for one PDS (a paper written before pds was recorded is kept).
export async function getPapersForPds(pds) {
  const all = await getAll("papers");
  return all.filter(p => !p.pds || p.pds === pds);
}

export async function clearPds(pds) {
  const db = await open();
  const tx = db.transaction(["papers", "repos"], "readwrite");
  for (const p of await getPapersForPds(pds)) tx.objectStore("papers").delete(p.uri);
  for (const r of await getRepoStates()) if (r.pds === pds) tx.objectStore("repos").delete(r.did);
  return txDone(tx);
}


// Editor state: LOCAL ONLY. The server keeps no state; a draft's authoritative
// record and blobs live on the user's PDS. IndexedDB holds what is ergonomic to
// keep in the browser: workspace (open tabs, active tab, split) and unsaved
// text buffers keyed `draft:<did>/<rkey>`.
export const getWorkspace = (key) => getOne("workspace", key);
export const putWorkspace = (w) => putMany("workspace", [w]);
export const getBuffer = (key) => getOne("buffers", key);
export const putBuffer = (b) => putMany("buffers", [b]);

export async function deleteBuffer(key) {
  const db = await open();
  return new Promise((res, rej) => {
    const tx = db.transaction("buffers", "readwrite");
    tx.objectStore("buffers").delete(key);
    tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
  });
}

export async function deleteWorkspace(key) {
  const db = await open();
  return new Promise((res, rej) => {
    const tx = db.transaction("workspace", "readwrite");
    tx.objectStore("workspace").delete(key);
    tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
  });
}
