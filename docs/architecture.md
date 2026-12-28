# argestes client architecture — one WASM engine: viewer + distributed search

Status: design note, 2026-12-28. Builds on the two seeded papers
(`papers/hop-search.typ`, `papers/distributed-index.typ`): PDS-hop traversal,
cached query frontiers as warm starts, WASM scoring/proof-checking in the
client, index state distributed back into PDS records.

## 0. The bet

One browser bundle is both the reader and the crawler.

1. **The Merkle search tree makes reads verifiable for ~500 bytes.** A record
   comes with a proof CAR that chains to the repo's signed commit. Any peer can
   cache or re-serve a record, and the client still trusts only the signature.
2. **The index lives in peers' repos as content-addressed shards, addressed by
   hash bucket.** A repo collection keyed `bucket -> shard` is a hash table
   whose lookup is `com.atproto.sync.getRecord` (proof of existence or absence
   against the signed root). No central index, no firehose, no load balancer.
3. **A WASM worker scheduled like a game engine does the work.**
   Crawl / verify / index / score / publish are systems running on a budgeted
   tick loop over a content-addressed world state. Every search is also a
   crawl, and every crawl leaves a verifiable shard behind.

## 1. Substrate: what a PDS actually gives us

All measured on the local dev PDS (`localhost:2583`) on 2026-12-28.

| primitive | call | returns | measured |
|---|---|---|---|
| head | `com.atproto.sync.getLatestCommit?did=` | `{cid, rev}` | ~120 B JSON |
| proof of record | `com.atproto.sync.getRecord?did=&collection=&rkey=` | CAR: commit + MST path + record | 3 574 B for a 3 050 B record (3 blocks; proof overhead 524 B) |
| proof of absence | same, missing rkey | CAR: commit + MST path | 200 OK, 2 blocks, 351 B |
| blocks by CID | `com.atproto.sync.getBlocks?did=&cids[]=` | CAR of the requested DAG blocks | 1 record block: 2 643 B in 2 699 B |
| repo diff | `com.atproto.sync.getRepo?did=&since=rev` | CAR diff since `rev` | 701 B for +1 record vs 2 666 B full repo |
| enumerate | `com.atproto.repo.listRecords?repo=&collection=&cursor=&reverse=` | records in rkey order | `cursor` = start-after rkey; TID rkeys = chronological |
| repos on a host | `com.atproto.sync.listRepos` | paginated repo list | `listReposByCollection` exists on relays only, not on a PDS |
| blobs | `com.atproto.sync.getBlob` / `com.atproto.repo.uploadBlob` | bytes by CID | 5 MiB `blobUploadLimit` (dev PDS) |

**MST facts**, verified by decoding a real proof CAR from `sync.getRecord`:

- node = `{l, e: [{p, k, t, v}]}`: `l` left-subtree CID, entries with `p`
  shared-prefix length, `k` key suffix, `t` subtree CID, `v` record CID;
- key = `collection/rkey` (e.g. `net.bisks.protoxiv.paper/3n5qn3wsgak2o`);
- a key's layer = leading zero bits of `SHA-256(key)` (two layer-0 keys sat in
  the root node; layer-1 keys sat in a subtree);
- the tree shape is deterministic from the key set: same records ⇒ same root
  CID. A CID is therefore a comparable summary of repo state.

**CORS**: every sync endpoint above returns `Access-Control-Allow-Origin: *`
on the dev PDS, so the browser can fetch proofs and blocks directly from any
PDS that keeps this behavior.

### What the MST buys

- **Inclusion and exclusion proofs** for a record, verified against the signed
  commit root (verify SHA-256 CID chain, then commit signature over the root).
- **Delta sync by CID**: compare roots; unchanged subtrees are identical CIDs;
  fetch only changed blocks (`getRepo?since=`).
- **Collection range**: all `net.bisks.protoxiv.paper/*` keys are contiguous in
  the key order; TID rkeys sort chronologically.
- **Gossipable state**: a signed `(rev, root)` is a compact claim about the
  whole repo that another client can check.
- **Provable point lookups**: rkey → MST path is O(log n) blocks.

### What it does not buy (be honest)

- **No completeness proof.** A PDS can omit records from `listRecords` or serve
  different views to different clients (split view). `getRecord` proves absence
  of one key, not "no more records in the collection".
- **No server-side search / range-with-proof endpoint.** A client that wants a
  proven range walks the MST itself with `getBlocks` (the lazy range scan in
  §4.3).
- **No global log.** v3 commits don't chain to a transparency log; freshness
  claims are only as good as the peer gossip you have.

## 2. Requirements

1. One bundle: view Typst papers + search all PDSes hosting the paper
   collection. No backend of ours; a PDS is the only server in the system.
2. Local-first latency: warm queries < 16 ms from the local index; cold network
   queries stream first results in 100–400 ms.
3. Untrusted peers: a hit is shown as verified only with a proof; shard bytes
   are content-addressed and untrusted until decoded/checked.
4. No firehose: discovery is crawl + peer exchange, not a relay subscription.
5. Every client can contribute: crawl results and index shards are published
   back into the client's own PDS (opt-in when write auth exists).
6. Bounded and polite: per-host budgets, idle-time scheduling, no central
   infrastructure to scale.

## 3. Processes and world state

Three processes in one tab:

- **UI (main thread)** — router, paper view, search box, results list; the
  Typst compiler (typst.ts WASM) runs in a worker, not the main thread.
- **Engine worker** — the Rust→WASM core (`argestes-core.wasm`) plus the tick
  scheduler ("the game loop"); owns the block store.
- **Block store** — IndexedDB (metadata/index) + OPFS (bulk blocks). Not a
  cache of UI state: a content-addressed database keyed by CID, so sharing and
  verification are the same operation.

World state (everything keyed by CID unless noted):

```
block: CID -> bytes                       # immutable, verified on insert
doc:   at-uri -> { cid, repo, title, authors, categories, createdAt,
                   tokens, len, verified, indexedAt }
repo:  did -> { pds, rev, root, lastCheck, backoff, paperCount }
peer:  did -> { pds, buckets: bitmask, shardsSeen, failures, lastSeen }
shard: bucket -> { recordUri, blobCid, summary, publisherDid }
frontier: [ { kind: repo|doc|peer, key, priority, due } ]
profile: { terms, authors, categories, seen[] }        # local only, never published
```

## 4. The engine: a schedule, not a request

A fixed-budget tick loop instead of reactive fetches:

- **Tick budget** ~4–8 ms of compute; between ticks yield to the message queue
  (`setTimeout(0)` / `MessageChannel` in the worker, `requestIdleCallback` on
  the main thread when visible).
- **Task classes** (priority order):
  - P0 — query deadline work (decode shard, merge, verify top hits);
  - P1 — view prep (proof for the opened paper, blob fetch, compile handoff);
  - P2 — verify + index inbound blocks;
  - P3 — crawl frontier (head checks, diffs, hop expansion);
  - P4 — publish (build shard blobs, putRecord) + gossip;
  - P5 — idle prefetch: hot buckets, recommended authors, warm frontiers.
- **Systems**: `net` (XRPC + per-host token bucket, backoff, concurrency),
  `verify` (DAG-CBOR → CID → MST path → commit sig), `index` (tokenize →
  postings → BM25 stats), `score` (top-k), `publish` (canonical shard bytes →
  blob → record), `schedule` (frontier, deadlines, deterministic peer sampling).
- **Determinism**: applying blocks is commutative; index state is a pure
  function of the set of blocks seen. Two clients that saw the same blocks have
  identical indexes, identical canonical shard bytes, identical shard CIDs.
  That is what makes shards content-addressed and mergeable, and what lets a
  client send "I have CIDs X" instead of diffs.

The WASM core is small and boring on purpose: strict canonical DAG-CBOR + CID
(SHA-256), MST node decode/verify/delta-walk/lazy range scan, record schema
validation, UTF-8 tokenizer, posting lists (varint delta + tf + field mask),
BM25 top-k, canonical shard codec + XOR filter, seedable PRNG for peer
sampling. SIMD for tokenizing/bitmaps; `SharedArrayBuffer` between workers when
our origin sets COOP/COEP, single-threaded fallback otherwise.

## 5. Search: each repo is a shard table

### 5.1 Shards are bucket records

- Term bucket: `bucket(term) = le16(hash(term)) mod B`, `B = 256` for v1
  (rkey = `b` + 3-digit bucket: `b000` … `b255`).
- Collection `science.argestes.shard` (placeholder NSID; the final name needs a
  domain we control — see §10). One record per bucket per publisher repo:

```
{ "$type": "science.argestes.shard", "createdAt": "...",
  "bucket": 123, "version": 1,
  "blob": { "$type": "blob", "ref": { "$link": "<cid>" },
            "mimeType": "application/x-argestes-shard", "size": 118000 },
  "summary": { "docs": 812, "terms": 4321, "bytes": 118000,
               "avgLen": 1450, "sources": 14, "builtAt": "..." },
  "bloom": { "$bytes": "<base64, ~512 B of term hashes>" },
  "peers": ["did:plc:...", "..."] }
```

`rkey` is the bucket id, so a `putRecord` replaces the shard for that bucket
and the repo's own MST key order keeps buckets lexically sorted. A query
bucket lookup is a **point lookup with proof**:
`sync.getRecord?(did=peer, collection=..., rkey=b123)` → inclusion proof;
a missing bucket returns a CAR with commit + absence proof — the peer provably
has no shard for that bucket in that revision.

Shard bytes (`AKXS1`, canonical, sorted, no padding):

```
magic "AKXS1" | u8 version
doc table:  [ at-uri, record cid, title, authors, categories, createdAt, len ]
term dict:  sorted terms + (offset, df)
postings:   per term: varint-delta docIds, tf, field mask (title/abstract/body)
stats:      N, avgLen, totalBytes
```

No positions in v1 (phrase search costs 2× size; revisit). `docId` = index in
the shard's doc table; the stable key is the AT-URI; merging two shards is a
set union by AT-URI keeping the newer record CID.

### 5.2 Query path

1. **Local** — tokenize → buckets → local shard store → BM25 top-k → render.
   Warm path, no network. Shows "N docs indexed locally".
2. **Peer fan-out** (on miss, on demand, or when the user widens search):
   - pick peers from the peer table (authors, publishers seen, gossip);
     deterministic sample: sort by `H(queryCid || peerDid)`, take 8–16, prefer
     peers with a good verification record;
   - for each query bucket, `sync.getRecord` on each selected peer (parallel
     4–8); parse the proof CAR; verify against the commit root; absence proof
     ⇒ peer has no such bucket, nothing hidden;
   - fetch the blob with `sync.getBlob`, verify CID, decode, check the term's
     postings; merge candidate docs with local docs;
   - score with shard-local BM25 + doc priors (recency, citations); global
     stats approximated by sums over fetched shards (each summary carries N,
     avgLen, df) — label scores as approximate;
   - soft deadline 250 ms, hard 800 ms; results stream in as shards land.
3. **Verify** — every hit carries a record CID. Verify a sample (top 3 + 10%)
   with `sync.getRecord` (or all in the background); mismatch ⇒ drop peer,
   decrement reputation, re-rank.
4. **Feedback** — verified hits enter the local doc store + index; the query
   frontier is cached (tokens → buckets, peers, top doc CIDs, time) so the next
   similar query warm-starts from it (the "cached frontier" of
   `hop-search.typ`). Searching made the local index better.
5. **Contribute** — dirty buckets are rebuilt on idle and, with write auth,
   published to the user's own PDS: `uploadBlob` + `putRecord(rkey=bNNN)`.

### 5.3 Crawl: walking the graph of Merkle trees

- **Seeds**: (1) DIDs already in the local index; (2) authors of viewed papers;
  (3) sibling repos on the same PDS (`sync.listRepos`); (4) peers named in
  shard `peers` lists (gossip); (5) optionally, a relay's
  `listReposByCollection` as an *untrusted hint* (never trusted, only a lead).
- **Per-repo refresh**: `sync.getLatestCommit` (1 RTT, ~120 B) → compare
  `(rev, root)`; unchanged ⇒ done; changed ⇒ `sync.getRepo?since=rev` diff CAR
  → verify blocks → index changed records. Measured: 701 B for one appended
  record vs 2 666 B full repo.
- **New repo**: full `getRepo` CAR (paper repos measured 6 255 B for 2 papers
  and ~120 KB for a 116k-char paper), or for big repos: `listRecords` to find
  rkeys + `getRecord` proofs for the papers only.
- **Hops**: from a repo, edges lead to authors (DID → their PDS → all their
  repos), PDS siblings (`listRepos`), citations/references if extracted from
  the Typst source, and shard `peers`. Score frontier by query/profile
  relevance × recency × author trust; budget per hop (e.g. 8 repos/hop, 2
  hops) — the PDS-hop traversal of `hop-search.typ`.
- **Politeness**: per-host token bucket (2 req/s, burst 4), 1–2 concurrent per
  host, exponential backoff on errors, respect `saveData`.
- **Range scan on the MST** (for agents/hosts that hold *record* collections,
  e.g. a shard table): the client can fetch only the MST subtree for a key
  range `[lo, hi)` using `getBlocks` child-by-child and verify against the
  root — a proof-carrying B-tree range scan without any search endpoint.

### 5.4 Recommendations (query-less, low latency)

- **Profile** (local only): term weights of the last N viewed/pinned papers +
  authors + categories + citation neighbors.
- **Candidates**: local postings top-k, author/citation edges, and (only when
  idle) one peer probe over the profile's top buckets with a 150 ms deadline.
- **Ranking**: BM25(profile terms) + λ₁ recency + λ₂ author affinity + λ₃
  citation in-degree computed from the verified local graph. All local; no
  telemetry, no firehose, no central recommendation service.

## 6. Wire formats (v1 sketch)

- `science.argestes.shard` — bucket shard record (above).
- `science.argestes.witness` — optional crawl claim:
  `{ repo: did, rev, root: cid, papers: [{rkey, cid}], crawledAt }`.
  A shortcut, not a trust anchor: verifier checks `root` against
  `getLatestCommit` and re-proves sampled records.
- `science.argestes.peer` — optional peer advertisement
  `{ capabilities: ["shard"], note }`; the peer's identity is its repo DID
  (found via the DID doc → PDS → repo).
- All new collections: same NSID prefix chosen from a domain we own.

## 7. Latency budget

| step | target | how |
|---|---|---|
| warm local query | < 16 ms | WASM postings → top-k over ≤ 10k docs (measure in M2) |
| verify one record proof | < 1 ms | DAG-CBOR decode + SHA-256 chain + commit sig |
| head check (freshness) | 1 RTT | `getLatestCommit`, ~120 B |
| delta sync after change | 1 RTT | `getRepo?since=`, ~700 B/record |
| cold peer query, first results | 100–400 ms | 8 peers parallel: getRecord + getBlob |
| cold peer query, full window | ≤ 800 ms | soft/hard deadlines, streaming merge |
| view a paper | compile-bound | typst compile in worker; proof fetch < 1 RTT |

## 8. Threat model / honest gaps

- **Completeness / split view.** Per-key proofs; a PDS can hide records or
  serve different trees. Mitigations: gossip `(rev, root)` claims (witness
  records), sampled audits from multiple crawlers, local re-check on revisit.
  No full fix — same trust shape as atproto today.
- **Lying shards.** CID makes bytes immutable but not true. A peer can omit
  docs, inflate tf, or lie in summaries/blooms. Mitigations: hits carry record
  CIDs and are proven with `getRecord`; shard-only candidates are scored as
  hints until verified; peers earn reputation from verification; query several
  peers; blooms are only negative hints (false positives cost a fetch).
- **Sybil / spam.** DIDs are cheap. Trust signals: handle verification
  (DNS/HTTP well-known), citation in-degree from verified papers, per-DID
  mute/block lists, provenance weighting (docs verified locally outrank
  shard-only hits). No global trust authority.
- **Free riding.** Publishing costs blob storage; v1 contribution is opt-in.
  No incentive mechanism; shards are small and bounded by bucket.
- **Privacy.** Local-by-default queries. Peer fan-out reveals query buckets
  (term hashes) to the peers/PDS you read from — bounding disclosure to bucket
  level; background prefetch makes most queries local.
- **Browser constraints.** Some PDSes may not send CORS headers (then the
  browser cannot read them; document as a requirement or use a gateway, which
  reintroduces a server). Storage quotas: evict derived state, keep blocks by
  CID reuse. Background tabs are throttled: service worker/periodic sync helps
  only for installed PWAs. Write auth is atproto OAuth (DPoP) in production and
  against the dev PDS (loopback client id).
- **Bucket collisions.** A bucket holds multiple terms; shard decode is
  `O(bucket size)`, not O(1) per term. B=256 keeps shards ≈100 KB–1 MB; tune B
  after measuring.

## 9. Milestones (testable slices)

- **M1 — verified reads** (no search). `argestes-core` crate: DAG-CBOR/CID, MST
  proof verify, delta walk, record validation; wasm-bindgen + unit tests from
  captured proof CARs. Viewer: open paper via `sync.getRecord`, show verified
  ✓; tampered CAR fails verification. Repo view shows head `rev`.
- **M2 — local index + search.** Tokenizer, postings, BM25 in WASM; engine
  worker + IndexedDB; crawl repos on the configured PDS (`sync.listRepos` +
  `getRepo`); search box. Acceptance: query "blob" returns the Figures-as-Blobs
  paper; warm query < 16 ms on the seeded corpus; 10k-doc synthetic bench.
- **M3 — delta crawl + hops.** Scheduler/politeness, `getLatestCommit` →
  `getRepo?since`, frontier over authors/PDS siblings, cached frontiers.
  Acceptance: `submit.py` a paper → next poll indexes it via a ~700 B diff;
  crawl stays within token bucket.
- **M4 — shard publish + peer fan-out.** Bucket records + blob upload (dev
  session), peer table, fan-out with deadlines, sample verification +
  reputation. Acceptance: two browser profiles (alice/bob): A publishes a
  shard; B with an empty local index finds A's paper via A's shard; proof
  verifies; a tampered shard is rejected and its peer demoted.
- **M5 — recommendations + warm start + polish.** Local profile, idle prefetch,
  warm frontiers, latency HUD.

## 10. Open decisions (recommendations in bold)

1. **NSID domain.** New collections need an NSID under a domain we control
   (net.bisks... is bisks.net's namespace; the paper collection is theirs).
   **argestes.science → `science.argestes.shard`, `science.argestes.witness`,
   `science.argestes.peer`.**
2. **Bucket count / shard size.** **B = 256 v1; measure, then B = 1024 if
   buckets exceed ~1 MB.**
3. **Postings with positions?** **No positions v1** (half the size); phrase
   queries later.
4. **Peer rendezvous**: **PDS records only in v1** (no inbound sockets, works
   in any browser); WebRTC/WebTransport between live tabs later.
5. **Who publishes shards**: **the user's own repo via OAuth (dev:
   accounts.json session)**, opt-in; allow dedicated indexer repos too — the
   record format doesn't care.
6. **Query privacy vs quality**: local-only default; network search explicit
   or on miss. **Bucket-level disclosure only.**
7. **Search text**: tokenize `abstract` + stripped Typst prose (skip code
   blocks) v1; **keep the raw source in the record for re-indexing later.**

## 11. Implementation status — 2026-12-28 (local dev)

What is actually built and tested (vs. the milestones in §9):

- **Engine** `engine/argestes-core` (Rust→WASM, `bash engine/build.sh`): CID
  v1 base32 parse/verify (`cid`), canonical DAG-CBOR encode + decode with
  `$link`/`$bytes` (`cbor`), CAR v1 reader hash-checking every block (`car`),
  MST inclusion/absence proofs + `parse_repo_diff` for `getRepo` CARs
  (`proof`, `repo`), BM25 `SearchIndex` (`index`), AKXS1 shards (`shard`).
  WASM exports: `cid_for_raw`, `cid_for_dag_cbor`, `verify_raw_cid`,
  `verify_record_cid`, `encode_dag_cbor_json`, `verify_inclusion_proof`,
  `verify_absence_proof`, `proof_summary`, `proof_record`, `parse_repo_diff`,
  `tokenize_text`, `SearchIndex`, `shard_bucket`, `query_buckets`,
  `build_shards`, `shard_search`, `shard_summary`.
  Tests: 23 unit + 5 integration (`cargo test`), incl. real proof/diff CARs
  from the dev PDS.
- **Client** (`app/`, static, no server logic): papers list + WASM search,
  verified ✓ chips (`verify_record_cid`), `mst proof ✓` via `getProofCar` +
  `verify_inclusion_proof`, atproto OAuth sign-in (`@atproto/oauth-client-browser`,
  handle typeahead, DPoP session; `oauth-client-metadata.json` or loopback client id),
  repo/record browser, Typst render via typst.ts; on https it runs in seed mode
  (static `seed.json`) with no PDS.
- **Local store** (`app/lib/store.js`, IndexedDB db `argestes` v3): `papers`
  (keyed AT-URI, with cid + raw value + pds), `repos` (`{did, rev, root, pds,
  lastCheck}`), `peers` (reputation + absence memo), `shards` (verified AKXS1
  blobs keyed `${did}/${rkey}`, re-CID-checked on read), and — editor only —
  `workspace` (`{key, tabs, active, at}`) and `buffers` (`{key, texts, at}`)
  keyed `draft:<did>/<draftRkey>`. No manuscript bytes or draft state live on
  the droplet.
- **Crawl** (M3): warm start paints from IndexedDB, then `listRepos` compares
  `rev` per repo; changed repo → `getRepo?since=<rev>` diff CAR (new repo →
  full `getRepo`) → `parse_repo_diff` → changed records verified and upserted.
  Measured: 862 B diff for one new paper. **Gap**: deletions are not detected
  (a diff CAR only carries added/changed blocks).
- **Shards** (M4): `bucket(term) = sha256(term)[0]` (≡ `u16_le(sha256) % 256`,
  B = 256); AKXS1 layout = magic `AKXS1` + version 1 + varint n_docs, n_terms,
  doc table (uri, cid, title, authors, categories, createdAt, len), sorted term
  dict with delta postings (doc id, tf, mask: 1 title / 2 abstract / 4 body),
  512 B bloom (`{"$bytes": ...}`, bit = `u16_be(h[1..3]) % 4096`). Record:
  `{ "$type":"science.argestes.shard", bucket, version:1, blob, summary:
  {docs,terms,bytes,avgLen(int — atproto has no floats),builtAt}, bloom,
  peers:[] }`, rkey `bNNN`. `publishShards` uploads blobs + putRecord from a
  signed-in session (alice.test: 256 records, 256 050 B).
- **Peer fan-out** (M4): `discoverPeers` = `listRepos` DIDs (with rev) +
  known peers, sorted by reputation (`score = ok − 2·failures`). For each query
  bucket (`query_buckets`) → `getRecord` proof → `proof_record` (verified
  record cid) → `getBlob` + `verify_raw_cid` → `shard_search` → top candidates
  verified with their own `getRecord` proof (`verifyHit`) and folded into the
  local index ("via shard ✓"). Absence proofs memoised per peer head rev; shard
  blobs cached in IndexedDB (`warm`/`absent@rev` counters in the status line).
  A bad proof/cid/blob rejects the shard and demotes the peer.
  **Gap**: hits are verified only for the top 5 candidates; commit *signatures*
  are not yet verified (the hash chain to the commit root is).
- **Recommendations** (M5): local-only profile in localStorage (term weights
  from title×3/abstract×1 via `tokenize_text`, authors, categories, seen URIs);
  query-less strip ranked BM25(profile terms) + recency + author/category
  affinity; reason chip shown per recommendation.
- **A11y / small screens**: skip link, focus-visible outline, `role=status
  aria-live=polite` status, labelled inputs, route changes focus `#view`,
  contrast fixes, ≤640 px layout with no horizontal overflow at 390 px.

- **Browser editor** (Phase 9, `app/editor.js` + `app/lib/{draft,editor-cm,tid}.js`):
  routes `#/new` and `#/edit/<did>/<rkey>` (a draft rkey, its
  `draft-<paperRkey>` copy, a published paper seeded as an edit copy, or a
  fresh TID). CodeMirror 6 + `codemirror-typst` from the vendored bundle
  `app/vendor/editor/cm.js` (built by `scripts/vendor-editor`; one copy of
  `@codemirror/state`/`@lezer/highlight`), one `EditorState` per buffer, tabs
  for `main.typ` + text assets, binary tab (image preview / metadata).
  Debounced `compileHtml` over the in-memory VFS renders the HTML preview in a
  shadow root; diagnostics carry `file:line` and clicking jumps (`resolvePath`
  suffix-matches the VFS path to the buffer, `gotoLine`). The exporter's
  constant "under active development" warning is filtered out.
  **State map:** the authoritative manuscript is a PUBLIC draft record in
  `science.argestes.draft` (paper shape + `paperRkey?`) on the author's PDS,
  with asset bytes as blobs; rkey is a client TID for a new paper and
  `draft-<paperRkey>` for edits. IndexedDB keeps only `workspace` (tabs,
  active tab) and unsaved `buffers`. Save = `uploadBlob` dirty assets then
  `putRecord(swapRecord = loaded cid, null on create)`; a stale save returns
  `InvalidSwap` and the editor offers reload/overwrite. Publish = save →
  `putRecord` `net.bisks.protoxiv.paper` (create-only for new, `swapRecord`
  against the paper's current cid when editing) → `deleteRecord` draft;
  discard = `deleteRecord` draft. cocoon refcounts `public_blob_refs` per
  commit and calls `deleteUnreferencedBlob`, so blobs only the draft named are
  reclaimed (verified: `getBlob` 400 after removing an asset / discarding;
  published blobs stay 200). A publish dispatches `argestes:published` so the
  app folds the new record into its in-memory paper cache before routing.
  On the static https site `#/paper/<did>/<rkey>` resolves the DID document to
  the author's PDS (works signed-out); sign-in points the crawler at the
  session's PDS (`argestes:pds` auto, cleared on sign-out).
