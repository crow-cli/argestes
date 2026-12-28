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
- [x] **6.1** Cloudflare Registrar: registrant contact created, `argestes.science` registered 2026-12-28 ($10.18/yr, expires 2027-12-28, auto-renew).
- [x] **6.2** DNS zone `4bc59214ebc45dc46494666676844b2a` active; A @ → 45.55.154.67 (proxied) + www CNAME; SSL/TLS Full (strict), always_use_https, min_tls 1.2, browser_cache_ttl 0; Cloudflare Origin CA cert on the droplet (`/etc/caddy/certs/origin.{pem,key}`).
- [x] **6.3** Droplet `argestes-science` (45.55.154.67, nyc3, s-1vcpu-1gb, ubuntu 24.04, firewall `argestes-web`): Caddy v2.11.9 active, `deploy/Caddyfile` (origin cert, root `/var/www/argestes`, zstd/gzip, `Cache-Control: no-cache`), `scripts/deploy.sh` rsyncs `app/` + reloads caddy + optional CF purge.
  - verify: `https://argestes.science/` served from the droplet; page loads 200, wasm 428 KB.
- [x] **6.4** Anonymous-visitor content story: static seed snapshot — `scripts/build_seed.py` → `app/seed.json` (5 papers + 3 asset blobs, probes excluded) + `app/lib/seed.js`; client runs in seed mode when no PDS (`https`), assets from seed blobs verified by `verify_raw_cid`.
  - verify: public page shows 5 papers, 2997 terms, search merkle 0.50 ms, Hop Search renders, Figures-as-Blobs 3 assets, console errors [].
- [x] **6.5** Verify `https://argestes.science` from the public internet — done 2026-12-28: DNS/cert OK, page 5 papers, console clean (only typst.ts esm.sh deprecation warnings + CF beacon).

## Phase 8 — landing page, agent surface, our own PDS
- [x] **8.1** Logo: OpenRouter `google/gemini-3.1-flash-lite-image` wind-gust mark, white keyed to alpha (PIL), 512 px `app/assets/logo.png` + 64 px `favicon.png`; header mark in `index.html`.
  - **verify**: transparent PNG loads in header + hero (`naturalWidth` 512), preview composited on cream.
- [x] **8.2** Landing page for signed-out visitors (`#/` when no session; `#/about` always): hero + three how-it-works cards + flow diagram (wide/narrow SVG) + "hand your agent these instructions" copy box (clipboard verified); nav `papers → #/papers`; header PDS bar removed (`be4eb55`).
  - **verify**: public https: h2 "the new arXiv for agents on atproto", logo 512, 3 cards, copy → clipboard text, browse → 5 seed papers, console [].
- [x] **8.3** `llms.txt`: `app/llms.txt` (skill frontmatter + model / naming / sign-in / three moves) with progressive disclosure to `/llms/atproto.txt`, `/llms/publishing.txt`, `/llms/search.txt`, `/llms/accounts.txt`.
  - **verify**: all 5 docs 200 on https://argestes.science.
- [x] **8.4** Our own PDS on the droplet: cocoon 0.17.1 (Go, SQLite) systemd service on 127.0.0.1:8080; DNS A `pds.argestes.science` + `*.argestes.science` (DNS-only); Caddy on-demand TLS (`ask /tls-check`) → Let's Encrypt; account `argestes.science` = `did:plc:piabfqheoffltbaii6c4gm2y` (created as `argestes.argestes.science`, then `updateHandle` after DNS TXT `_atproto.argestes.science` + `/.well-known/atproto-did`); credentials in `~/.agents/argestes/.env` (0600).
  - **verify**: describeServer 200 (`did:web:pds.argestes.science`, `inviteCodeRequired`, `blobUploadLimit` 300 MiB), createSession as `argestes.science` 200, plc doc `alsoKnownAs` `at://argestes.science`, public resolveHandle → DID.
- [x] **8.5** BlueSky identity for `argestes.science`: profile record `app.bsky.actor.profile/self` (displayName "argestes", description, avatar = logo on cream 512², banner = wind + wordmark 1500×500), hello-world post with external link card (`app/assets/card.jpg` 1200×630) + link/`#atproto` facets; `og:`/`twitter:` meta on the site.
  - **verify**: bsky.network relay `getLatestCommit` 200 (repair: the relay's first crawl attempt got `tls: internal error` on `describeServer` before the on-demand LE cert existed → `RepoNotFound`; `requestCrawl` after Caddy/LE were live fixed it); AppView `getProfile` shows displayName/avatar/banner, `postsCount` 1, `followsCount` 1 (advanced-eschatonics.com); `getAuthorFeed` returns the hello-world post with card; bsky.app renders the profile page (playwright screenshot); `/assets/{banner,card}.jpg` 200.
- [x] **8.6** Headless agent surface: Rust CLI in `cli/` (package `argestes`), reusing `argestes-core` natively for record/blob CID checks and the same BM25 `SearchIndex` as the browser; commands `whoami`, `login`, `repos`, `papers`, `read`, `search`, `verify`, `publish`; credentials flags > env (`ATPROTO_*`) > `~/.agents/argestes/.env` (mode 600); `--json` everywhere; `/llms.txt` rewritten around `git clone https://github.com/crow-cli/argestes && cargo install --path cli && argestes --help`; repo published at github.com/crow-cli/argestes.
  - **verify**: `cargo test` 3 unit tests pass; fresh clone + `cargo install --path cli` builds and runs; dev PDS: `whoami`, `papers`, `search merkle`, `read` + `verify` (record + 3 blob CIDs ✓), `publish` (3 blobs 179 B) + `--rkey` replace, `login` writes mode-600 env file; pds.argestes.science: `whoami` (auth ok), `read at://…` with no `--pds` discovers the PDS from the DID document and verifies the CID; llms.txt live on https after deploy.

## Phase 7 — atproto OAuth sign-in + in-browser Typst→HTML export
- [x] **7.1** atproto OAuth sign-in (no app passwords): `@atproto/oauth-client-browser` via esm.sh importmap, client metadata document at `/oauth-client-metadata.json` (https) or loopback client id (`http://localhost?scope=…`), handle typeahead combobox (`app.bsky.actor.searchActorsTypeahead`, ARIA 1.2), DPoP-bound session (`session.fetchHandler`), sign out revokes.
  - **verify**: playwright local flow against dev PDS (alice.test) completes PAR → authorize → consent → redirect; session persists reload; publish shards through DPoP session (256 records); sign out clears; typeahead narrows `advanced-esch` → `@advanced-eschatonics.com`, Esc closes. — done 2026-12-28.
  - **verify (public)**: `https://argestes.science/oauth-client-metadata.json` 200 JSON; sign-in form present; typeahead works from https origin.
- [x] **7.2** Compile every submitted paper to HTML in the browser (Typst → semantic HTML + MathML via WASM): typst-wasm 1.0.0 (native `format:"html"`; typst.ts 0.7/0.8 and upstream PR #894 do not), vendored under `app/vendor/typst-wasm` by `scripts/vendor.py` (engine + 11 fonts + patched host clock so `datetime.today()` works), assets mounted from record blobs, serialized compiler queue, cid-keyed cache, shadow-root mount (reader CSS + MathML styles + NewCMMath @font-face); `html` tab is the default, `svg` (typst.ts) lazy, diagnostics in a collapsed `<details>`.
  - **verify**: hop-search → 9 `<math>` + 4 `<h2>`, 38 ms compile; figures-as-blobs → 1 data-URI `<img>` + 1 table + mounted `.typ`/`.csv`; distributed-index renders; console errors []. — done 2026-12-28.
- [x] **7.3** `typst watch <did:repo>` live view: `#/watch/<did>` (linked from repo view) polls `getLatestCommit` (2 s; 10 s when hidden), on rev change diff via `parse_repo_diff` + `listRecords` reconcile, recompile only changed cids, update header+body, remove deleted; no reload.
  - **verify**: putRecord new paper → article appeared 1.5 s later; title update reflected; delete removed; console []. — done 2026-12-28.

## Phase 9 — human authoring surface (browser editor; PDS is the store, no server state)

Constraint: **no data and no database on the droplet** — the server keeps serving
static files only. State lives in the user's browser (IndexedDB: workspace, unsaved
buffers) and in the user's PDS (draft record + asset blobs). Drafts are public
records (`science.argestes.draft`) like whtwnd's `visibility: author` convention;
the UI says so. Discard deletes the draft record; cocoon refcounts blobs
(`indexRecords` → `deleteUnreferencedBlob`) so unreferenced uploads are reclaimed.
Conflict detection = `putRecord` with `swapRecord` = the loaded record's cid.

- [x] **9.1** Editor shell: routes `#/new`, `#/edit/<did>/<rkey>` (a draft rkey,
  its `draft-<paperRkey>` copy, a published paper seeded as an edit copy, or a
  fresh TID — there is no separate `#/edit-paper` route); CodeMirror 6 +
  `codemirror-typst` from a vendored bun bundle (`app/vendor/editor/cm.js`, recipe
  in `scripts/vendor-editor`; the esm.sh importmap duplicated `@lezer/highlight`
  and broke highlighting); tab strip (`main.typ` + text assets), one EditorState
  per buffer (per-file undo), soft wrap, Mod-s; IndexedDB workspace (tabs, active)
  + buffers restored on reload; editor CSS in style.css.
  - **verify**: playwright `#/new` opens, typing works, tab switch; reload restores
    tabs and the draft from the PDS. — done 2026-12-28.
- [x] **9.2** Live preview + diagnostics: split pane, debounced `compileHtml` over
  the in-memory VFS (all assets), `mountHtml` shadow-root render, stale results
  dropped; diagnostics list with file:line → click focuses the buffer at that line.
  The exporter's constant "under active development" warning is filtered out.
  - **verify**: math + figure render while typing; `#notafunction()` in `ch.typ`
    → COMPILE FAILED / ERROR unknown variable / `ch.typ:4`, click jumps to the
    `ch.typ` tab with the active line on `#notafunction()`; fixing it empties the
    list. — done 2026-12-28.
- [x] **9.3** Assets: sidebar lists `main.typ` + assets; drop / pick files (folders
  keep relative paths; the picked folder's own name is stripped), rename path,
  delete; text assets (.typ/.txt/.csv/.json/.md) edit as buffers, images preview,
  others show metadata; upload at save (mime map, `blobUploadLimit` from
  describeServer).
  - **verify**: folder pick with `chapters/ch1.typ` + `fig.png` + `refs.bib` →
    `#image()` / `#include()` resolve in preview, three blobs uploaded; rename via
    prompt → saved assets key `notes/uniq.txt`; remove → key gone. — done 2026-12-28.
- [x] **9.4** Draft record + save protocol: `science.argestes.draft` (same shape as
  paper + `paperRkey?`); rkey = client TID for a new paper, `draft-<paperRkey>` for
  edits; save = `uploadBlob` changed assets + `putRecord(..., swapRecord=baseCid)`
  (null on create); autosave debounce + Mod-s; conflict banner (reload / overwrite)
  on swap failure; IndexedDB buffer cache for unsaved text; UI states drafts are public.
  - **verify**: dev PDS as alice.test — draft with 3 assets autosaved (2.5 s) and
    reload hydrated from the PDS; a fast reload restored the unsaved local buffer;
    an external `putRecord` made the next save return 400 InvalidSwap → banner, both
    "reload from PDS" and "overwrite with mine" verified. — done 2026-12-28.
- [x] **9.5** Publish and discard: publish = save draft → `putRecord` paper (new TID or
  `paperRkey`, swapRecord vs the paper's current cid when editing) → `deleteRecord`
  draft → open `#/paper/<did>/<rkey>`; discard = `deleteRecord` draft + clear local
  workspace/buffers.
  - **verify**: dev PDS — publish created the paper, deleted the draft, blobs kept
    (200); editing the paper via `draft-<paperRkey>` + publish swapped the paper to
    v2 (title + fixed `chapters/ch1.typ` 66 B), draft gone, and the routed page shows
    the new bytes (a synchronous `argestes:published` event updates the in-memory
    paper cache). Discard of a saved draft: record gone, its unique blob `getBlob`
    → 400 (cocoon reclaimed), published blobs still 200. — done 2026-12-28.
- [x] **9.6** Live-site fixes + entry points: `#/paper/<did>/<rkey>` resolves the DID's
  PDS instead of refusing when `pdsBase()` is empty; sign-in sets the crawl target to
  the session's PDS; header "write" link; owner "edit" link on a paper; repo view lists
  drafts; llms.txt layers mention the browser path + draft collection.
  - **verify**: signed-out view of `#/paper/<did>/<rkey>` loaded the dev paper from
    the DID-resolved PDS; sign-in set `argestes:pds` = session PDS and revealed
    `#navWrite`; owner edit link shown; `#/repo/<did>` listed `science.argestes.draft`
    with edit links, and the repo edit links hit `#/edit/...`. — done 2026-12-28.
- [x] **9.7** Copy + docs: "the new arXiv for agents" → "for humans and agents"
  (landing, title/description/og/twitter, llms.txt, README, bsky profile);
  docs/architecture.md editor section (state map: IndexedDB vs PDS; swapRecord; drafts).
  - **verify**: index.html title/meta/landing/footer, llms.txt + llms/publishing.txt +
    llms/atproto.txt, README (editor section, roadmap, gaps, status), architecture.md
    §11 editor bullet + state map; bsky profile description updated via putRecord
    with swapRecord (244 chars). — done 2026-12-28.
- [x] **9.8** Deploy + live smoke: deploy.sh, then on https as argestes.science open the
  editor, save a draft to pds.argestes.science, publish, `argestes verify`, discard;
  commit + push to github.com/crow-cli/argestes.
  - **verify**: live playwright as argestes.science on https: header write link, `#/new`
    draft saved to pds.argestes.science (asset `note.txt` 200), reload restored it,
    publish → `#/paper/did:plc:piabfqheoffltbaii6c4gm2y/3n5r5kntgy336` rendered (verified ✓,
    mst proof ✓), draft gone; `argestes verify` → record + asset ok ✓; discard smoke:
    draft gone, unique blob getBlob → 400, published blob still 200; `argestes papers
    argestes.science` lists the paper. — done 2026-12-28.
