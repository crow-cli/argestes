// shards.js — AKXS1 bucket shards (M4): publish your local index into
// `science.argestes.shard` records, and fan queries out to peers' shard
// records with MST proofs. Untrusted bytes: every blob is CID-checked and
// every record proof is verified in the WASM engine before it is used.
import { NSID, getProofCar, getBlob, listRepos, resolveIdentity, toPaper,
         uploadBlob, putRecord } from "./pds.js";
import * as store from "./store.js";

export function bytesToB64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

export function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const shardRkey = (bucket) => "b" + String(bucket).padStart(3, "0");

// --- publish -----------------------------------------------------------------
// docs: [{uri, cid, title, authors, categories, createdAt, abstract, body}]
export async function publishShards(eng, session, docs, onProgress) {
  const built = JSON.parse(eng.build_shards(JSON.stringify(docs)));
  const builtAt = new Date().toISOString();
  let bytes = 0, n = 0;
  for (const item of built) {
    const rkey = shardRkey(item.bucket);
    const blob = await uploadBlob(session, b64ToBytes(item.blob), "application/x-argestes-shard");
    const record = {
      $type: NSID.shard,
      bucket: item.bucket,
      version: 1,
      blob,
      summary: { ...item.summary, builtAt },
      bloom: { $bytes: item.bloom },
      peers: [],
    };
    await putRecord(session, NSID.shard, rkey, record);
    bytes += item.summary.bytes;
    n++;
    if (onProgress) onProgress(n, built.length);
  }
  return { buckets: n, bytes };
}

// --- peers + reputation ------------------------------------------------------
// score = verified shards - 2 * failures; peers are tried best-first.
export async function bumpPeer(did, { ok = 0, fail = 0 }) {
  const list = await store.getPeers();
  const p = list.find(x => x.did === did) || { did, score: 0, ok: 0, failures: 0 };
  p.ok = (p.ok || 0) + ok;
  p.failures = (p.failures || 0) + fail;
  p.score = p.ok - 2 * p.failures;
  p.lastSeen = Date.now();
  await store.putPeer(p);
  return p;
}

// Peers best-first by reputation: [{did, rev}] (rev from listRepos lets us
// memoise absence proofs until the peer's head moves).
export async function discoverPeers(selfDid) {
  const known = await store.getPeers();
  const score = new Map(known.map(p => [p.did, p.score || 0]));
  let peers = [];
  try { peers = (await listRepos()).map(r => ({ did: r.did, rev: r.rev || null })); } catch (_) { /* offline */ }
  const have = new Set(peers.map(p => p.did));
  for (const p of known) if (!have.has(p.did)) peers.push({ did: p.did, rev: null });
  peers = peers.filter(p => p.did !== selfDid);
  peers.sort((a, b) => (score.get(b.did) || 0) - (score.get(a.did) || 0));
  return peers;
}

async function recordAbsent(did, rkey, rev) {
  if (!rev) return;
  const list = await store.getPeers();
  const p = list.find(x => x.did === did) || { did, score: 0, ok: 0, failures: 0 };
  p.absent = p.absent || {};
  p.absent[rkey] = rev;
  await store.putPeer(p);
}

// --- peer fan-out ------------------------------------------------------------
// Session cache: `${did}/${rkey}` -> {bytes} | {absent: true} | {bad: true}.
const shardCache = new Map();

async function fetchShard(eng, did, bucket) {
  const rkey = shardRkey(bucket);
  const ckey = `${did}/${rkey}`;
  if (shardCache.has(ckey)) return shardCache.get(ckey);
  // warm start: a shard blob we already verified and stored (hash re-checked)
  try {
    const st = await store.getShard(ckey);
    if (st && st.bytes && eng.verify_raw_cid(st.bytes, st.blobCid)) {
      const out = { bytes: st.bytes, cached: true };
      shardCache.set(ckey, out);
      return out;
    }
  } catch (_) { /* fall through to network */ }
  const key = `${NSID.shard}/${rkey}`;
  const car = await getProofCar(did, NSID.shard, rkey);
  const rec = JSON.parse(eng.proof_record(car, key));
  let out;
  if (!rec.cid) {
    // no record for that bucket: only ok with a valid absence proof
    if (!eng.verify_absence_proof(car, key)) throw new Error("bad absence proof");
    out = { absent: true };
  } else {
    if (!eng.verify_record_cid(JSON.stringify(rec.value), rec.cid)) throw new Error("shard record cid mismatch");
    const blobCid = rec.value?.blob?.ref?.$link;
    if (!blobCid) throw new Error("shard record has no blob");
    if (typeof rec.value.bucket === "number" && rec.value.bucket !== bucket) throw new Error("shard bucket mismatch");
    const bytes = await getBlob(did, blobCid);
    if (!eng.verify_raw_cid(bytes, blobCid)) throw new Error("shard blob cid mismatch");
    if (eng.shard_summary(bytes) === "{}") throw new Error("not an AKXS1 shard");
    out = { bytes };
    try { await store.putShard({ key: ckey, blobCid, bytes, at: Date.now() }); } catch (_) {}
  }
  shardCache.set(ckey, out);
  return out;
}

// Query peers for the query's buckets. Calls onHit(shardHit, peerDid) for
// every hit every peer's shard returns; never trusts bytes the engine
// rejected (bad proofs/blobs demote the peer).
export async function peerSearch(eng, { query, peers, onHit, deadlineMs = 800 }) {
  const buckets = JSON.parse(eng.query_buckets(query));
  const stats = { peers: 0, shards: 0, hits: 0, failed: 0, warm: 0, skipped: 0, buckets: buckets.length };
  if (!buckets.length) return stats;
  const deadline = performance.now() + deadlineMs;
  const known = new Map((await store.getPeers()).map(p => [p.did, p]));
  const list = peers.map(p => (typeof p === "string" ? { did: p, rev: null } : p));
  for (const { did, rev } of list.slice(0, 8)) {
    if (performance.now() > deadline) break;
    let tried = false;
    const row = known.get(did) || {};
    for (const b of buckets) {
      if (performance.now() > deadline) break;
      const rkey = shardRkey(b);
      // absence memo: proven absent at this exact head → nothing to ask
      if (rev && row.absent && row.absent[rkey] === rev) { stats.skipped++; continue; }
      let got;
      try { got = await fetchShard(eng, did, b); }
      catch (e) { stats.failed++; await bumpPeer(did, { fail: 1 }); continue; }
      tried = true;
      if (got.absent) { await recordAbsent(did, rkey, rev); continue; }
      stats.shards++;
      if (got.cached) stats.warm++;
      for (const h of JSON.parse(eng.shard_search(got.bytes, query, 20))) {
        stats.hits++;
        if (onHit) onHit(h, did);
      }
    }
    if (tried) { stats.peers++; await bumpPeer(did, { ok: 1 }); }
  }
  return stats;
}

// Verify a shard-only hit: sync.getRecord proof → record cid matches the
// value → value matches the shard's claimed cid → build the paper.
export async function verifyHit(eng, hit, peerDid, pds) {
  const m = /^at:\/\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(hit.uri);
  if (!m) throw new Error("bad hit uri");
  const [, did, collection, rkey] = m;
  const key = `${collection}/${rkey}`;
  const car = await getProofCar(did, collection, rkey);
  const rec = JSON.parse(eng.proof_record(car, key));
  if (!rec.cid) throw new Error("hit not in repo");
  if (rec.cid !== hit.cid) throw new Error("hit cid mismatch");
  if (!eng.verify_record_cid(JSON.stringify(rec.value), rec.cid)) throw new Error("hit record cid mismatch");
  if (!eng.verify_inclusion_proof(car, key, hit.cid)) throw new Error("hit proof failed");
  const id = await resolveIdentity(did);
  const p = toPaper(id, hit.uri, rec.value, rec.cid);
  if (!p) return null;
  p.pds = pds;
  p.via = peerDid;
  p.verified = true;
  return p;
}
