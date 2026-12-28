# PLAN — argestes local dev sprint

## **DO NOT ASK USER FOR FEEDBACK — THIS IS THE USER FEEDBACK.**
## **DO NOT ASK USER FOR NEXT STEPS — THESE ARE THE NEXT STEPS.**

Trajectory: **1 → 2 → 3 → 4 → 5 → 6** (hosting last, after local dev is done).

### Build & test commands
- Engine host tests: `cd engine && cargo test`
- Engine wasm build:
  `cd engine && cargo build --release --target wasm32-unknown-unknown && wasm-bindgen --target web --out-dir ../app/engine --out-name argestes_core target/wasm32-unknown-unknown/release/argestes_core.wasm`
- Local site: `uv --project /home/thomas/.agents/skills/use-uv run python -m http.server 8081 --bind 0.0.0.0 --directory /home/thomas/projects/argestes/app`
- Dev PDS: docker container `arkxiv-pds` on `http://localhost:2583` (accounts alice.test / bob.test / thomas.test in `pds/accounts.json`; papers seeded with `scripts/seed.py`)
- Browser tests: playwright via `UV --project ~/.agents/skills/use-uv run python /tmp/argestes_test.py`

---

## Phase 1 — rebrand + plan files
- [x] **1.1** Rename repo dir `arkxiv` → `argestes`; replace arkxiv branding in README, docs/architecture.md, app title/header/footer, scripts docstrings; keep reading `net.bisks.protoxiv.paper` (other people's NSID) and add `science.argestes.*` for new collections.
  - **verify**: `git grep -in arkxiv` only shows historical/provenance mentions; page title says argestes. — done 2026-12-28: only PLAN/TODO mention arkxiv; app title/header = argestes; docs use science.argestes.*
- [x] **1.2** Write `TODO.md` + `PLAN.md`; clear the old paused goal and `goal_start` the new one. — done 2026-12-28: goal_reset → goal_start status=active

## Phase 2 — engine core (`engine/argestes-core`, M1a)
- [x] **2.1** Cargo crate: `wasm-bindgen`, `sha2`, `serde`, `serde_json`; module layout `cid`, `cbor`, `index`; `cargo test` on host.
  - **verify**: `cargo test` passes. — done 2026-12-28: 11 unit + 2 fixture tests pass (`cargo test` in engine/)
- [x] **2.2** CID v1 (sha-256, base32 lower, no pad): `cid_for_raw(bytes)`, `cid_for_dag_cbor(bytes)`, `parse_cid(s)`, `verify_raw_cid(bytes, cid)`.
  - **verify**: unit vectors — empty raw digest CID `bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku`; a seeded blob CID from dev PDS matches; wrong bytes → false. — done 2026-12-28: tests in engine/src/cid.rs + tests/fixtures.rs (PNG blob bafkreigzt77… matches)
- [x] **2.3** DAG-CBOR canonical encoder for JSON-ish records (`{ "$link": cid }` → tag 42 `0x00|cid bytes`; blob maps; map key order length-then-lex; int/float/string/bytes/bool/null) + `verify_record_cid(value_json, cid_str)`.
  - **verify**: for all 5 seeded papers from dev PDS, `getRecord` returns a `cid`; `verify_record_cid(value, cid)` is true; mutate title → false. — done 2026-12-28: tests/fixtures.rs verifies real figures-as-blobs + hop-search record cids (incl. blobs); tamper fails; browser shows verified ✓
- [x] **2.4** BM25 search index in WASM: `SearchIndex::new()`, `add_doc(did, rkey, title, text)`, `search(query, limit) -> JSON [{did,rkey,score}]`, `doc_count()`.
  - **verify**: unit tests on toy corpus; in browser query `blob` ranks the Figures-as-Blobs paper first; warm query < 16 ms. — done 2026-12-28: 5 docs / 2997 terms indexed in 20 ms; query `blob` 0.50 ms → 1 match, Figures as Blobs first; `hop` → Hop Search
- [x] **2.5** wasm build wired into `app/engine/argestes_core.js` + `_bg.wasm`; `app/lib/engine.js` loads it with `new URL('../engine/argestes_core_bg.wasm', import.meta.url)`.
  - **verify**: node/browser import works, exports present. — done 2026-12-28: wasm 171 KB; browser loaded it, search + verify worked, console errors []

## Phase 3 — argestes thin client (local)
- [x] **3.1** Rebrand UI (title, header, tagline, footer) to argestes; remove server `/render` dependency (drop HTML tab; everything client-side).
  - **verify**: page loads from static server with no /render calls in console; titles say argestes. — done 2026-12-28: served by plain `python -m http.server 8081 --directory app`; tabs = rendered/typst source/record
- [x] **3.2** Search box backed by the WASM index: after crawling papers from the PDS, `add_doc` all; input calls `search`; result cards with score; status line shows docs/terms/latency; keep empty state.
  - **verify**: playwright types `blob` → Figures-as-Blobs card; types nonsense → no match; console clean. — done 2026-12-28: status `5 docs, 2997 terms (indexed in 20 ms) · 1 match · 0.50 ms`; nonsense → `no papers match`; console errors []
- [x] **3.3** Verified reads: when opening a paper, fetch `getRecord` (has `cid`), verify with WASM; show `verified ✓` chip; tampered value fails.
  - **verify**: seeded paper shows verified ✓; a test that mutates the value yields ✗ (unit or page). — done 2026-12-28: cards and paper head show verified ✓; tests/fixtures.rs tamper test fails as expected

## Phase 4 — sign-in with your PDS (local dev)
- [x] **4.1** `lib/pds.js`: `resolveHandle(handle)` via `com.atproto.identity.resolveHandle` on the configured PDS (or plc) → DID doc → PDS endpoint; `createSession(identifier, password)` → `{did, handle, accessJwt, refreshJwt}` stored in localStorage; `getSession()`, `logout()`.
  - **verify**: sign in as `thomas.test` with the dev password against localhost:2583; header shows handle; reload keeps session; sign out clears. — done 2026-12-28: playwright signed in as @thomas.test, session survived reload, sign out restored the form
- [x] **4.2** After sign-in: default repo view = own DID; list papers still reads the PDS.
  - **verify**: playwright sign-in flow sees own repo and papers. — done 2026-12-28: my repo → thomas.test, 2 records; papers list reloaded (5 docs)

## Phase 5 — MST proofs (M1b)
- [x] **5.1** CAR parser (varint header, block iteration) + DAG-CBOR decoder in Rust.
  - **verify**: decode a real `sync.getRecord` proof CAR from dev PDS; root commit CIDs verify. — done 2026-12-28: `engine/src/car.rs` (validates every block's sha-256 against its CID, `get(cid)`) + `engine/src/cbor.rs` (`Cbor` enum, `decode`, tag-42 links); tests/fixtures/proof-{inclusion,absence}.car are real `sync.getRecord` CARs from the dev PDS, commit root `did:plc:r6hrr…` decoded, all blocks hash-check.
- [x] **5.2** `verify_inclusion_proof(root_cid, car_bytes, key, expected_value_cid)` and `verify_absence_proof(root_cid, car_bytes, key)`.
  - **verify**: real getRecord proof true; absent rkey absence proof true; flip a byte / wrong key → false. — done 2026-12-28: `engine/src/proof.rs` (`mst_walk` over the atproto MST: `p`/`k`/`t`/`l`, layer = leading-zero bits of sha-256 in 2-bit steps); wasm exports `verify_inclusion_proof`, `verify_absence_proof`, `proof_summary`; `cargo test` 17 unit + 2 fixture + 2 proof tests pass (real inclusion/absence CARs true, tampered value/byte false); browser paper page shows `mst proof ✓` (getProofCar → wasm), console errors []

## Phase 5A — local persistence + delta crawl (M3)
- [x] **5A.1** IndexedDB store (`app/lib/store.js`): papers keyed by AT-URI (with record cid + raw value), repo state `{did, rev, root, pds, lastCheck}`, peer table.
  - **verify**: values survive reload; no localStorage size limits; `store` open/upgrade works. — done 2026-12-28: db `argestes` stores papers/repos/peers; playwright read back 6 papers from IDB; warm reload built index in 7 ms from cache.
- [x] **5A.2** Warm start: hydrate papers from IndexedDB before network; build index; then `sync.getLatestCommit` per known repo; unchanged rev → skip; changed rev → `sync.getRepo?since=rev` diff CAR → engine `parse_repo_diff` → upsert records.
  - **verify**: reload serves cached list with no `listRecords`; `submit.py` a new paper → next load shows it, status reports a delta fetch (~700 B) not a full crawl. — done 2026-12-28: warm reload 0 getRepo requests (`PDS up to date · 3 repos · 13 ms`); submit to alice while tab open → reload fetched one `getRepo?did=…&since=3n5qn5tp3o22o` 862 B → `+1 paper`, indexed in 7 ms, `moraine` search finds it; console errors []. Engine: `parse_repo_diff` + `Cbor::to_json` + `$bytes` (`cargo test` 18 unit + 3 integration tests).

## Phase 5B — shards (AKXS1) + peer fan-out (M4)
- [x] **5B.1** Engine shard codec: `bucket(term) = u16(sha256(term)) % 256`, `AKXS1` canonical sorted shard bytes, build from docs, decode + BM25 query; wasm exports.
  - **verify**: cargo tests round-trip a synthetic corpus; bucket of known terms stable. — done 2026-12-28: `engine/src/shard.rs` (magic+version, doc table, sorted term dict, delta postings, 512 B bloom; decode rejects truncation/garbage/unsorted); wasm `shard_bucket`, `query_buckets`, `build_shards`, `shard_search`, `shard_summary`; `proof_record` export; cargo test 23 unit + 5 integration pass.
- [x] **5B.2** Publish: bucket `science.argestes.shard` records `{bucket, version, blob, summary, bloom, peers}` rkey `bNNN`; `uploadBlob` + `putRecord` via session; button "publish shards".
  - **verify**: alice.test publishes; repo shows 256 (or touched-bucket) shard records with blob cids; record CID verifies. — done 2026-12-28: `app/lib/shards.js` `publishShards`; playlist signed in as alice.test → `published 256 shard records · 256050 B`; record cid + blob cid verified by the fan-out path (below); note atproto records reject floats → avgLen rounded int.
- [x] **5B.3** Peer fan-out: find peers (repo list + shard `peers`), for query buckets `sync.getRecord` proof → verify inclusion/absence → `getBlob` shard → decode → merge hits; verify hits with record proofs; reputation (tampered shard → demote).
  - **verify**: two browser profiles: alice publishes, bob (empty local index) finds alice's paper via her shard, proof ✓; tampered shard → rejected + peer demoted. — done 2026-12-28: playwright with `getRepo` blocked (empty index): query `moraine` → `peers: 3 repos · 1 shard · 1 hit · 1 verified`, card `Third Delta Probe` with `verified ✓ via shard ✓`, folded into local index; tampered getBlob (1 byte flipped) → `peers: 2 repos · 0 shards · 0 hits · 1 rejected`, no card, alice peer row failures=1 score=-2; console clean apart from the 3 blocked getRepo requests.

## Phase 5C — recommendations + warm start + polish (M5)
- [x] **5C.1** Local profile (viewed/pinned term weights, authors, categories) + query-less recommendations strip ranked BM25(profile) + recency + author affinity; cached query frontier (tokens → buckets/peers/top docs) warm-starts repeated queries.
  - **verify**: view a paper → reload → recommendation strip proposes related paper; repeated query hits frontier cache. — done 2026-12-28: `app/lib/recommend.js` (localStorage profile, BM25 via engine + recency + author/category affinity); viewed "Hop Search over Merkle Repos" → 3 recs with reason chips, persisted across reload; warm shard path: reload + repeat query → `1 shard · 0 hits · 1 warm · 2 absent@rev` with 0 shard getRecord / 0 getBlob requests (IDB shard cache + absence memo at peer head rev).
- [x] **5C.2** Small-screen / keyboard / a11y pass: responsive layout ≤ 390 px, focus-visible, labels on inputs, aria-live status, skip link, contrast.
  - **verify**: playwright 390×844 screenshot no horizontal overflow; keyboard tab reaches search → first card; console clean. — done 2026-12-28: 390×844 list + paper `scrollWidth == innerWidth`; first Tab = skip link visible; tab order skip→header→nav→PDS→sign-in→search→cards; `#status` role=status aria-live=polite, `#q` labelled; contrast fixes for `.uri`/`.note`; console errors []. Screenshots /tmp/argestes/{mobile,mobile-paper,recs}.png.

## Phase 6 — HOSTING (do at the END, after local dev; see TODO.md)
- [ ] **6.1** Cloudflare Registrar: create registrant contact (BLOCKED: needs user's real name/street/city/state/zip/country/phone/email — ask user), buy `argestes.science` ($10.18/yr), auto-renew.
- [ ] **6.2** DNS zone + A @ → 45.55.154.67 (proxied) + www CNAME; SSL/TLS Full (strict) with a Cloudflare origin cert (or Caddy ACME).
- [ ] **6.3** Droplet `argestes-science` (45.55.154.67, already created, caddy installed by cloud-init): Caddyfile serving `/var/www/argestes`; deploy script rsyncs `app/` and reloads caddy.
  - partial 2026-12-28: `scripts/deploy.sh` + `deploy/Caddyfile` written and run — `http://45.55.154.67/` serves the app (200, wasm 428 KB, console errors []); 443/domain block comes with 6.2. Anonymous visitors get 0 papers (default PDS unreachable) → 6.4.
- [ ] **6.4** Decide anonymous-visitor content story (default PDS / seed index records).
- [ ] **6.5** Verify `https://argestes.science` from the public internet (DNS, cert, page, browser console clean); commit + report.
