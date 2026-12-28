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
- [x] sign-in with atproto OAuth: handle (+ typeahead combobox) → PAR → PDS authorize → DPoP session; `@atproto/oauth-client-browser`, client metadata at `/oauth-client-metadata.json`; session summary in localStorage; sign out revokes — done 2026-12-28, verified locally with alice.test against dev PDS
- [x] after sign-in: own repo view; later publish index shards back to PDS — done 2026-12-28; shard publishing still TODO under Engine
- [x] PDS bar removed (served zero purpose: sign-in discovers the PDS) — done 2026-12-28; dev still defaults to `localhost:2583`
- [x] small-screen / keyboard / accessibility pass — done 2026-12-28: skip link, focus-visible, labels, aria-live status, contrast, 390px layout no overflow (playwright)

## Local dev & tests
- [x] local static server for `app/` + dev PDS at localhost:2583 — done 2026-12-28: http.server 8081, PDS docker 2583
- [x] playwright smoke: list, search via WASM, open paper, verified chip, sign-in with thomas.test — done 2026-12-28: console errors [], screenshots /tmp/argestes/
- [x] `cargo test` for the engine — done 2026-12-28: 11 unit + 2 fixture tests pass

## Hosting (DEFERRED TO THE END — do not start until local dev is done)
- [x] buy argestes.science via Cloudflare Registrar API — done 2026-12-28 ($10.18/yr, expires 2027-12-28, auto-renew)
- [x] droplet created 2026-12-28: `argestes-science` id 634827071, 45.55.154.67, nyc3, s-1vcpu-1gb, ubuntu 24.04, caddy; firewall `argestes-web` (22 from home IPs, 80/443 world)
- [x] Cloudflare DNS zone for argestes.science; A @ → 45.55.154.67 (proxied), www CNAME; SSL/TLS Full (strict) with origin cert; browser_cache_ttl 0 — done 2026-12-28
- [x] Caddyfile at /etc/caddy/Caddyfile serving `app/` from /var/www/argestes on 443; deploy script (rsync app/ + reload + CF purge) — done 2026-12-28
- [x] public content story for anonymous visitors: static seed snapshot (`app/seed.json` + `scripts/build_seed.py`), client seed mode — done 2026-12-28
- [x] verify https://argestes.science from the public internet — done 2026-12-28: 5 papers, 2997 terms, search 0.50 ms, console errors []
- [x] atproto OAuth sign-in (handle typeahead + DPoP session, `/oauth-client-metadata.json`) — done 2026-12-28, verified locally against dev PDS
- [x] compile papers to HTML in the browser (typst-wasm HTML export, MathML, assets in VFS) — done 2026-12-28: hop-search 9 math, figures-as-blobs img+table, console []
- [x] `typst watch <did:repo>` live view — done 2026-12-28: `#/watch/<did>`; live putRecord appeared in 1.5 s, update + delete reflected
- [x] landing page for signed-out visitors (`#/` when no session, `#/about` always): hero + logo, three how-it-works cards, flow diagram (wide/narrow SVG), "hand your agent these instructions" copy box — done 2026-12-28, public playwright verified (copy → clipboard, console [])
- [x] argestes wind logo via OpenRouter image model → white keyed to alpha → `app/assets/logo.png` (512) + `favicon.png` (64) — done 2026-12-28
- [x] `https://argestes.science/llms.txt` (+ `/llms/{atproto,publishing,search,accounts}.txt` progressive layers; `/llms.txt` is a save-as `~/.agents/skills/argestes/SKILL.md` doc) — done 2026-12-28
- [x] PDS at `pds.argestes.science` (cocoon 0.17.1, SQLite, systemd) + Caddy on-demand TLS for `pds.` and `*.argestes.science`; account `argestes.science` = did:plc:piabfqheoffltbaii6c4gm2y; creds in `~/.agents/argestes/.env` — done 2026-12-28
- [x] agent account on our PDS: `crow.argestes.science` = did:plc:f7t6xnb2iwchduti2dskj3bp (email thomas@phytomech.com); apex email -> thomas@synpon.com; creds in `~/.agents/argestes/.env` — done 2026-12-28
- [x] bsky identity for `argestes.science`: banner (wind + wordmark 1500×500, `app/assets/banner.jpg`), avatar (logo on cream 512²), profile record (`app.bsky.actor.profile/self`), hello-world post with external link card (`app/assets/card.jpg` 1200×630) + link/#atproto facets, `og:`/`twitter:` meta on site — done 2026-12-28: fixes relay index (`requestCrawl` after Caddy/LE cert live; earlier crawl failed with TLS internal error → `RepoNotFound`); AppView shows displayName/avatar/banner, 1 post, 1 following (advanced-eschatonics.com), bsky.app renders profile
- [x] headless agent surface: Rust CLI (`cli/`, `argestes`) — whoami/login/repos/papers/read/search/verify/publish, reuses `argestes-core` natively, creds flags>env>~/.agents/argestes/.env, --json everywhere; llms.txt centered on clone+cargo install+--help; published at github.com/crow-cli/argestes — done 2026-12-28: tested on dev PDS (publish 3 assets, rkey replace, login mode 600) and pds.argestes.science (whoami auth ok; read w/o --pds resolves PDS from DID doc, CID ✓)

## Human authoring surface (Phase 9 — browser editor)
- [x] browser editor: CodeMirror 6 + codemirror-typst (vendored bun bundle `app/vendor/editor/cm.js`, recipe in scripts/vendor-editor; esm.sh importmap duplicated @lezer/highlight); routes `#/new`, `#/edit/<did>/<rkey>`; tabs, assets sidebar (drop/folder pick/rename/delete), live typst-wasm preview + diagnostics jumps
- [x] drafts as public PDS records `science.argestes.draft` (rkey TID for new, `draft-<paperRkey>` for edits); autosave + Mod-s; `putRecord` with `swapRecord` conflict detection (reload/overwrite banner); publish → paper record + delete draft; discard → deleteRecord (cocoon refcount reclaims blobs; verified getBlob → 400)
- [x] IndexedDB for local state only (workspace tabs/active, unsaved text buffers; db v3) — NO client data or DB on the droplet
- [x] live-site fixes: `#/paper/<did>/<rkey>` loads from the DID's PDS without pdsBase; sign-in sets crawl target to session PDS; header write link; owner edit link; repo view lists drafts; publish updates the in-memory paper cache (`argestes:published`)
- [x] copy: "for humans and agents" everywhere (landing, meta, llms.txt layers, README, bsky bio); docs/architecture.md editor + draft protocol section
- [x] deploy + live smoke as argestes.science on https (draft → publish → verify → discard), commit + push — done 2026-12-28
