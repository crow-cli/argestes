# TODO — argestes

## **DO NOT ASK USER FOR FEEDBACK — THIS IS THE USER FEEDBACK.**
## **DO NOT ASK USER FOR NEXT STEPS — THESE ARE THE NEXT STEPS.**

Unordered scope capture for **argestes** (formerly arkxiv): the thin-client
preprint viewer + client-side search engine on atproto.

## Identity & repo
- [x] rename repo arkxiv → argestes (dir, README, docs, app strings) — done 2026-12-28
- [ ] new NSIDs under argestes.science: `science.argestes.shard`, `science.argestes.witness`, `science.argestes.peer`; keep reading `net.bisks.protoxiv.paper` for interop
- [ ] keep docs/architecture.md current with what is actually built

## Engine (Rust → WASM, `engine/argestes-core`)
- [ ] CID: sha-256 CIDv1 base32 for raw + dag-cbor; parse/verify CIDs
- [ ] DAG-CBOR canonical encoder (json→bytes; `$link`, blob) so a record's CID can be verified against the PDS's cid
- [ ] raw blob CID verification
- [ ] CAR parser (varint header + blocks) in Rust
- [ ] DAG-CBOR decoder in Rust
- [ ] MST inclusion proof verification: `sync.getRecord` CAR → root commit → path → record cid (accept: real proof verifies, tampered proof fails)
- [ ] MST absence proof verification
- [ ] tokenizer + postings + BM25 search index (addDoc, search)
- [ ] persist index locally (IndexedDB) — warm start
- [ ] delta crawl: getLatestCommit → getRepo?since → index new records (M3)
- [ ] shard format (AKXS1) + bucket records `science.argestes.shard` (M4)
- [ ] peer fan-out + proof verification + reputation (M4)
- [ ] recommendations (M5)

## Client (`app/`, static thin client — no server logic)
- [x] local viewer exists: papers list, paper render via typst.ts WASM, assets from blobs, repo browser
- [ ] argestes branding: title, header, tagline, footer; drop the server `/render` dependency (HTML tab)
- [ ] search box powered by the WASM index (replaces JS substring filter), score shown, warm query < 16 ms
- [ ] verified ✓ chip: `getRecord` cid verified via WASM
- [ ] sign-in with PDS: handle → plc DID doc → PDS → createSession (app password); session in localStorage; sign out
- [ ] after sign-in: own repo view; later publish index shards back to PDS
- [ ] dev PDS bar (`localhost:2583`) kept for local development
- [ ] small-screen / keyboard / accessibility pass

## Local dev & tests
- [ ] local static server for `app/` + dev PDS at localhost:2583
- [ ] playwright smoke: list, search via WASM, open paper, verified chip, sign-in with thomas.test
- [ ] `cargo test` for the engine

## Hosting (DEFERRED TO THE END — do not start until local dev is done)
- [ ] buy argestes.science via Cloudflare Registrar API ($10.18/yr) — **blocked**: CF account has no registrant contact / address book entry; needs real name, street, city, state, zip, country, phone, email (POST /accounts/{id}/registrar/contacts accepts them). Ask user when local dev is done.
- [x] droplet created 2026-12-28: `argestes-science` id 634827071, 45.55.154.67, nyc3, s-1vcpu-512mb-10gb, ubuntu 24.04, cloud-init installs caddy; firewall `argestes-web` (22 from home IPs, 80/443 world). Idle until launch.
- [ ] Cloudflare DNS zone for argestes.science; A @ → 45.55.154.67 (proxied), www CNAME; SSL/TLS Full (strict) with origin cert
- [ ] Caddyfile at /etc/caddy/Caddyfile serving `app/` from /var/www/argestes on 443; deploy script (rsync app/ + reload)
- [ ] public content story for anonymous visitors (default PDS? seed index records?) — decide after local dev
- [ ] verify https://argestes.science from the public internet
