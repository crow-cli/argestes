# TODO — argestes

## **DO NOT ASK USER FOR FEEDBACK — THIS IS THE USER FEEDBACK.**
## **DO NOT ASK USER FOR NEXT STEPS — THESE ARE THE NEXT STEPS.**

Unordered scope capture for **argestes** (formerly arkxiv): the thin-client
preprint viewer + client-side search engine on atproto.

## Identity & repo
- [x] rename repo arkxiv → argestes (dir, README, docs, app strings) — done 2026-12-28
- [x] new NSIDs under argestes.science: `science.argestes.shard`, `science.argestes.witness`, `science.argestes.peer`; keep reading `net.bisks.protoxiv.paper` for interop — done 2026-12-28: `NSID` map in app/lib/pds.js + docs
- [x] keep docs/architecture.md current with what is actually built — done 2026-12-28: §11 implementation status (modules, exports, IndexedDB stores, AKXS1 layout, fan-out flow, honest gaps: deletions, commit sigs, top-5 only)

## Engine (Rust → WASM, `engine/argestes-core`)
- [x] CID: sha-256 CIDv1 base32 for raw + dag-cbor; parse/verify CIDs — done 2026-12-28 (cargo test)
- [x] DAG-CBOR canonical encoder (json→bytes; `$link`, blob) so a record's CID can be verified against the PDS's cid — done 2026-12-28: verifies real PDS record cids
- [x] raw blob CID verification — done 2026-12-28: seeded PNG blob matches
- [x] CAR parser (varint header + blocks) in Rust — done 2026-12-28: `car.rs`, every block sha-256 checked against its CID
- [x] DAG-CBOR decoder in Rust — done 2026-12-28: `cbor.rs` (`Cbor` enum + `decode` + tag-42 links)
- [x] MST inclusion proof verification: `sync.getRecord` CAR → root commit → path → record cid (accept: real proof verifies, tampered proof fails) — done 2026-12-28: `proof.rs` + wasm, real proof true, tampered false, browser chip `mst proof ✓`
- [x] MST absence proof verification — done 2026-12-28: `verify_absence_proof`, real absence CAR true, wrong key false
- [x] tokenizer + postings + BM25 search index (addDoc, search) — done 2026-12-28: wasm, 5 docs / 2997 terms, blob query 0.5 ms
- [x] persist index locally (IndexedDB) — warm start — done 2026-12-28: `app/lib/store.js` caches papers (cid+raw value) + repo revs; warm reload rebuilt the index from cache in 7 ms with zero getRepo calls
- [x] delta crawl: getLatestCommit → getRepo?since → index new records (M3) — done 2026-12-28: `parse_repo_diff` (WASM) on real diff CAR; submit.py paper while tab open → one 862 B `since` fetch → +1 paper indexed & searchable
- [x] shard format (AKXS1) + bucket records `science.argestes.shard` (M4) — done 2026-12-28: `engine/src/shard.rs` codec + `build_shards`/`shard_search` wasm; `publishShards` uploaded 256 bucket records (256 KB) from alice.test
- [x] peer fan-out + proof verification + reputation (M4) — done 2026-12-28: shard records via `sync.getRecord` proof → blob CID check → `shard_search` → record proof verify → folded into local index; tampered blob rejected and peer demoted (score -2)
- [x] recommendations (M5) — done 2026-12-28: local-only profile (localStorage) + query-less "recommended for you" strip (BM25 over profile terms + recency + author/category affinity), reason chips; in-memory+IDB shard cache and absence memo warm-start repeated peer queries

## Client (`app/`, static thin client — no server logic)
- [x] local viewer exists: papers list, paper render via typst.ts WASM, assets from blobs, repo browser
- [x] argestes branding: title, header, tagline, footer; drop the server `/render` dependency (HTML tab) — done 2026-12-28
- [x] search box powered by the WASM index (replaces JS substring filter), score shown, warm query < 16 ms — done 2026-12-28 (0.50 ms)
- [x] verified ✓ chip: `getRecord` cid verified via WASM — done 2026-12-28: cards + paper head, tamper fails
- [x] sign-in with PDS: handle → plc DID doc → PDS → createSession (app password); session in localStorage; sign out — done 2026-12-28, verified in browser with thomas.test
- [x] after sign-in: own repo view; later publish index shards back to PDS — done 2026-12-28; shard publishing still TODO under Engine
- [x] dev PDS bar (`localhost:2583`) kept for local development — done 2026-12-28
- [x] small-screen / keyboard / accessibility pass — done 2026-12-28: skip link, focus-visible, labels, aria-live status, contrast, 390px layout no overflow (playwright)

## Local dev & tests
- [x] local static server for `app/` + dev PDS at localhost:2583 — done 2026-12-28: http.server 8081, PDS docker 2583
- [x] playwright smoke: list, search via WASM, open paper, verified chip, sign-in with thomas.test — done 2026-12-28: console errors [], screenshots /tmp/argestes/
- [x] `cargo test` for the engine — done 2026-12-28: 11 unit + 2 fixture tests pass

## Hosting (DEFERRED TO THE END — do not start until local dev is done)
- [ ] buy argestes.science via Cloudflare Registrar API ($10.18/yr) — **blocked**: CF account has no registrant contact / address book entry; needs real name, street, city, state, zip, country, phone, email (POST /accounts/{id}/registrar/contacts accepts them). Ask user when local dev is done.
- [x] droplet created 2026-12-28: `argestes-science` id 634827071, 45.55.154.67, nyc3, s-1vcpu-512mb-10gb, ubuntu 24.04, cloud-init installs caddy; firewall `argestes-web` (22 from home IPs, 80/443 world). Idle until launch.
- [ ] Cloudflare DNS zone for argestes.science; A @ → 45.55.154.67 (proxied), www CNAME; SSL/TLS Full (strict) with origin cert
- [ ] Caddyfile at /etc/caddy/Caddyfile serving `app/` from /var/www/argestes on 443; deploy script (rsync app/ + reload)
- [ ] public content story for anonymous visitors (default PDS? seed index records?) — decide after local dev
- [ ] verify https://argestes.science from the public internet
