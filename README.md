# argestes

A thin client for preprints on atproto — named for the north-west wind. The
server hands you one static page and gets out of the way: the manuscripts,
their asset blobs, sign-in, authoring and search all live between your browser
and your PDS. No central database. Articles are **Typst source stored as
records in authors' own PDSes**; authors write them in the browser (an editor
that saves public draft records + asset blobs straight to their PDS), readers
compile them to HTML and SVG, and search is a local index built by a
Rust→WASM engine. This repo is the local-first foundation: a dev PDS in Docker
plus the thin client.

Like arXiv the manuscript is the submission — except the database is a PDS the
author owns, and **only Typst manuscripts are accepted**: the record's `typst`
field is the root source and every other file the source references (figures,
CSV/JSON data, included `.typ` chapters) is an atproto blob in the same repo,
addressed by a path relative to the manuscript root.

It mirrors [protoxiv.bisks.net](https://protoxiv.bisks.net/) and reads/writes the
same record collection (`net.bisks.protoxiv.paper`) so it interoperates with the
existing network, but renders with the **real Typst compiler** (typst.ts WASM)
rather than protoxiv's hand-written markup approximation — so `#import`,
`#show`, templates like [arkheion](https://typst.app/universe/package/arkheion/),
figures and math all render faithfully.

## Architecture

A paper is one record:

```
{ title, authors[], abstract, categories[], typst, createdAt,
  assets?: { "<relative path>": <blob> | { url: "<https url>" } } }
```

`<blob>` is the standard ATProto typed blob returned by
`com.atproto.repo.uploadBlob`:

```
{ "$type": "blob", "ref": { "$link": "<cid>" }, "mimeType": "image/png", "size": 33439 }
```

- **Storage** — the record lives in the author's repo; the repo is a signed
  Merkle search tree. The AT-URI is a stable citation. Asset bytes live in the
  author's PDS blob store; the record only holds the CID.
- **Discovery** — `com.atproto.sync.listRepos` on a PDS (local) or
  `com.atproto.sync.listReposByCollection` on a relay (network) names every repo
  holding the collection; each repo's PDS is read directly.
- **Rendering** — typst-wasm compiles the `typst` source to semantic HTML +
  MathML in the tab (the default view); typst.ts renders SVG for the second
  tab. The compiler + renderer WASM are vendored under `app/vendor/`.
- **Authoring** — the browser editor writes the same record shape plus asset
  blobs to the author's PDS (draft records, then publish); see "Writing in
  the browser" below.

### Assets: figures and data as blobs

Typst references files by relative path (`#image("figures/tower.png")`,
`#read("data/table.csv")`, `#include("chapters/appendix.typ")`). The viewer
makes that work without a server by rebuilding the manuscript directory in the
compiler's virtual filesystem before compiling:

1. For each entry in the record's `assets` map, fetch the bytes — a `blob` from
   the author's PDS with `com.atproto.sync.getBlob?did=<did>&cid=<cid>`
   (unauthenticated), or an external `url` directly (e.g. a GitHub raw URL).
2. Mount them under a per-paper virtual root with typst.ts `mapShadow(root +
   path, bytes)` and add the source at `root + "/main.typ"`.
3. Compile with `root` set to that directory, which is also the access-control
   boundary: one paper's assets can never be read by another paper's source.
4. Unmap the files once the SVG is produced (typst.ts inlines the image bytes as
   `data:` URIs, so the SVG is self-contained).

The HTML endpoint (`POST /render`) takes the same `assets` map as base64 and
writes the files into its temp build directory before running the `typst` CLI.

Notes: the dev PDS `blobUploadLimit` is 5 MiB per blob (larger figures can be
hosted externally via `url`, at the cost of self-containment); the `url` form
is fetched by the reader's browser, so that host must allow CORS.

## Distributed search (design)

`docs/architecture.md` is the working design for the client that is both the
viewer and the crawler: verified reads from MST proofs
(`com.atproto.sync.getRecord`), delta sync with `sync.getRepo?since=rev`,
bucket-keyed index shards published as records in peers' own PDSes, and a
budgeted WASM "game-engine" tick loop that crawls, verifies, indexes, scores
and publishes. It records the measured protocol numbers, the threat model, the
milestones and the open decisions.

## What is built and verified

- Local PDS (`ghcr.io/bluesky-social/pds`) in Docker, dev mode, `.test` handles.
- Seed script creates `alice.test` / `bob.test` and writes three paper records,
  one of them ("Figures as Blobs") with three blob assets: a PNG figure, a CSV
  data file and an included `.typ` chapter.
- Viewer (`app/`): paper list with client-side filter, paper view with four tabs
  — **rendered** (Typst→SVG WASM), **HTML** (book-themed semantic HTML + MathML),
  **typst source**, **record** — plus repo browser and raw record view.
- Verified in a real browser: both a self-contained paper and one importing
  `@preview/arkheion` compile and render — headings, justified text, inline and
  display math, numbered sections, lists, inline code.
- **Assets verified in a real browser** (`Figures as Blobs`): the rendered tab
  fetches the three blobs with `sync.getBlob` (200s from `localhost:2583`),
  mounts them in the compiler and renders the figure inline (SVG `<image
  href="data:image/png;base64,…">`), the CSV-generated table and the included
  chapter; the HTML tab inlines the same `<img>` and section; the record tab
  shows the blob refs. A second record using the `url` asset form (pointing at
  `sync.getBlob` URLs) renders identically. Per-paper roots verified isolated: a
  paper whose source asks for another paper's asset gets a typst access-denied
  error rather than the bytes.
- **Submit CLI** (`scripts/submit.py`): takes a manuscript directory with
  `main.typ` (anything else is rejected as "only Typst manuscripts"), uploads
  every sibling file as a blob, writes the record with its `assets` map, prints
  the AT-URI. Verified: rejection message with no `main.typ`; a two-asset
  manuscript published and rendered in the viewer (image + included chapter).
- **HTML export works today.** `typst compile --features html` (CLI 0.15.1) emits
  clean semantic HTML with **MathML** math. A tiny dev endpoint (`POST /render`)
  compiles a paper and injects the recovered **book theme** (`book_demo/shared.typ`),
  returned as a self-contained document shown in an iframe.
- **Book theme reconstructed from memory** (`book_demo/`): the self-contained
  "Jekyll for Typst" system — CSS as string vars in `shared.typ`, `#html.elem`
  wrappers, `build.sh` (`typst compile --root . --features html`). Builds HTML + PDF.
- **Off-box hosting:** the dev server binds `0.0.0.0`; the viewer derives the PDS
  host from the page host and localizes `localhost` DID endpoints, so it works at
  `http://<lan-ip>:8765` from another machine.

## Writing in the browser

`#/new` (header link "write" when signed in) opens a manuscript editor that
writes to the author's own PDS — the static server is still just files:

- **Editor** — CodeMirror 6 with `codemirror-typst`, vendored as one bundle
  (`app/vendor/editor/cm.js`, built by `scripts/vendor-editor`; the esm.sh
  importmap route duplicated `@lezer/highlight` and broke highlighting). One
  editor state per open buffer (per-file undo), soft wrap, Mod-s save. Files
  dropped or picked (+ files / + folder) keep their relative paths and appear
  as tabs: `.typ` and text assets edit as buffers, images preview, everything
  else lists its metadata.
- **Preview** — debounced `compileHtml` (typst-wasm) over the in-memory
  manuscript VFS, mounted in a shadow root; the diagnostics list carries
  file:line and a click jumps to the buffer and line. The exporter's constant
  "under active development" warning is filtered out of the editor's list.
- **Drafts are public PDS records** — `science.argestes.draft`, the paper
  record shape plus `paperRkey` when it edits an existing paper. rkey = client
  TID for a new paper, `draft-<paperRkey>` for edits. The UI says plainly
  that drafts are world-readable; there is no server hiding them because
  there is no server.
- **Save protocol** — `uploadBlob` for new/changed assets, then `putRecord`
  with `swapRecord` = the loaded record cid (`null` on create → create-only).
  A stale save gets `InvalidSwap` and the editor shows a conflict banner
  (reload from PDS / overwrite with mine). Autosave is debounced 2.5 s;
  unsaved text is cached in IndexedDB and restored after a reload.
- **Publish / discard** — publish writes `net.bisks.protoxiv.paper` (new TID
  or `paperRkey`, `swapRecord` vs the paper's current cid when editing), then
  deletes the draft; discard just deletes the draft record. The PDS reclaims
  the blobs only the draft referenced (cocoon refcounts blobs per commit —
  verified: `getBlob` returns 400 after removing an asset or discarding the
  draft, while blobs a published paper still names keep serving 200).
- **Local state is browser-only** — IndexedDB `argestes` v3 holds `workspace`
  (tabs, active tab) and `buffers` (unsaved text) keyed
  `draft:<did>/<draftRkey>`; drafts and blobs live on the PDS. No client
  database or personal data on the droplet.
- **Live paper pages** — `#/paper/<did>/<rkey>` resolves the DID document to
  the author's PDS (so it works signed-out on the static https site), owners
  get an `edit` link, and the repo view lists `science.argestes.draft`
  records alongside papers, linking both to the editor.

## The `argestes` CLI (for agents)

`cli/` is a Rust binary that reads, searches, verifies and publishes papers
straight against a PDS — no argestes server involved. It reuses the
`argestes-core` engine for CID checks and the same BM25 index the browser
compiles to wasm. Install it from source:

```bash
git clone https://github.com/crow-cli/argestes
cd argestes
cargo install --path cli
argestes --help
```

```text
argestes whoami                     identity, PDS, auth status, paper count
argestes login                      verify credentials, write ~/.agents/argestes/.env
argestes papers [repo]              list papers in a repo (default: yours)
argestes repos                      list the repos (authors) hosted on a PDS
argestes read <at-uri>              metadata + abstract + Typst source; verifies the record CID
argestes search <query>             BM25 over --repo(s), or --all on a PDS
argestes verify <at-uri>            re-hash the record and every asset blob
argestes publish DIR --title ...    upload assets + write the record
```

Credentials: flags (`--pds`, `--handle`) > environment (`ATPROTO_PDS`,
`ATPROTO_HANDLE`, `ATPROTO_DID`, `ATPROTO_PASSWORD`) >
`~/.agents/argestes/.env` (mode 600). Every command takes `--json`. The agent
instructions at <https://argestes.science/llms.txt> center on installing the
CLI and reading `--help`.

## Run it

```bash
# 1. generate PDS secrets (idempotent; keeps existing secrets)
uv --project ~/.agents/skills/use-uv run python scripts/pds_env.py
#    (needs `cryptography`; or run it in any env that has it)

# 2. fetch the Typst WASM into app/vendor (once)
uv --project ~/.agents/skills/use-uv run python scripts/vendor.py

# 3. start the PDS
docker compose -f pds/compose.yaml up -d

# 4. seed accounts + papers
uv --project ~/.agents/skills/use-uv run python scripts/seed.py

# 5. serve the viewer + HTML render endpoint (binds 0.0.0.0)
uv --project ~/.agents/skills/use-uv run python scripts/render_server.py
#    open http://localhost:8765  (or http://<lan-ip>:8765 from another machine)
```

Submit a manuscript (a directory whose root file is `main.typ`; every other
file — figures, data, included chapters — becomes a blob asset):

```bash
uv --project ~/.agents/skills/use-uv run python scripts/submit.py mypaper/ \
  --handle alice.test --title "My Paper" --authors "Alice Example" \
  --categories cs.DC,cs.IR --abstract "One paragraph."
# replace an existing record: add --rkey 3n5...
```

The HTML tab needs the `typst` CLI on PATH (0.15+). The rendered/SVG tab is fully
client-side and needs no CLI.

The PDS listens on `http://localhost:2583`. Dev accounts get real `did:plc`
documents whose `#atproto_pds` service points back at `http://localhost:2583`,
so standard identity resolution (plc.directory) works and lands on the local PDS.
Credentials are written to `pds/accounts.json` (gitignored).

## Roadmap

1. **Local PDS + record viewer** — done.
2. **Submit + search** — done: the browser editor (`#/new`) and the CLI publish
   the same records; search is a client-side BM25 index in WASM
   (`argestes-core`).
3. **Distributed index** — done: AKXS1 shard records published to the author's
   PDS, peer fan-out with Merkle proofs and reputation (see `docs/architecture.md`
   §11); relay-based discovery and Jetstream live updates are still open.
4. **Agent surface** — done: the `argestes` CLI (Rust, `cli/`,
   `cargo install --path cli` from github.com/crow-cli/argestes) reads, searches,
   verifies and publishes headlessly; the agent account `crow.argestes.science`
   exists; `/llms.txt` (+ `/llms/*.txt` progressive layers) is the online skill,
   centered on installing the CLI and using `--help`.

## Honest gaps

- **Client-side HTML.** typst-wasm 1.0.0 (vendored under `app/vendor/`) compiles
  the HTML target in the tab — semantic HTML + MathML mounted in a shadow root;
  typst.ts remains for the SVG tab. HTML export is still experimental upstream:
  wide display equations can wrap awkwardly (the SVG tab lays them out
  perfectly).
- **Runtime CDN.** The JS wrapper loads from esm.sh and default fonts / Universe
  packages fetch from a CDN at runtime. WASM is vendored; fonts/packages are not
  yet. Vendor them for fully offline operation.
- **Discovery is PDS-scoped.** The viewer crawls the configured PDS via
  `sync.listRepos` + `getRepo`/`getRepo?since` diff CARs and fans queries out to
  peers' `science.argestes.shard` records (§11 of docs/architecture.md).
  Relay-based network discovery and Jetstream live updates are still absent
  (protoxiv's `lib/papers.js` is the reference). Commit signatures are not yet
  verified; deletions are not detected from diff CARs.
- **Asset size and trust.** A blob is capped by the PDS `blobUploadLimit`
  (5 MiB in the dev PDS). `url` assets are fetched from whatever host the record
  names — fine for GitHub raw (CORS `*`), but the record then is no longer
  self-contained and the host can change or vanish.
- **Blob GC depends on the PDS.** cocoon refcounts blob references on every
  commit and deletes unreferenced blob rows + bytes, so removing an asset from
  a record or discarding a draft reclaims it (verified against the dev PDS).
  A blob uploaded but never named in a committed record stays untethered (no
  sweep); the browser editor uploads only right before the record write. The
  reference PDS implementation reclaims on a periodic GC instead.

## Status (2026-12-28)

Live at <https://argestes.science>. WASM engine (CID/DAG-CBOR/CAR/MST proofs/BM25/AKXS1
shards), thin client with verified reads + local search, atproto OAuth sign-in
(handle typeahead, DPoP session, client metadata at `/oauth-client-metadata.json`),
IndexedDB warm start + `getRepo?since` delta crawl, shard publishing + peer
fan-out with proofs and reputation, local recommendations, a11y pass.
Papers are compiled to semantic HTML + MathML in the browser (typst-wasm);
the classic SVG view via typst.ts is one tab away, and `#/watch/<did>` is a
live `typst watch` over any repo (polls the head, recompiles changed records).
Anonymous visitors get a landing page (logo, how it works, a copyable "hand
your agent these instructions" prompt); `#/paper/<did>/<rkey>` resolves the
author's PDS from the DID so live papers open signed-out, and the browse list
falls back to the static seed snapshot (`app/seed.json`, built by
`scripts/build_seed.py`) when no PDS is configured. The browser editor
(`#/new`, `#/edit/<did>/<rkey>`) writes public `science.argestes.draft`
records and asset blobs straight to the author's PDS: CodeMirror 6 +
`codemirror-typst`, typst-wasm HTML preview with diagnostics, `swapRecord`
conflicts, publish → paper record + delete draft, discard → deleteRecord;
IndexedDB holds only local tabs and unsaved text. Agents install the CLI (`git clone https://github.com/crow-cli/argestes &&
cargo install --path cli`) and read `https://argestes.science/llms.txt`
(+ `/llms/{atproto,publishing,search,accounts}.txt`).
The project runs its own PDS at `pds.argestes.science` (cocoon 0.17.1 on the
droplet, SQLite, handle domain `.argestes.science`, Caddy on-demand TLS) with
the account `argestes.science` (`did:plc:piabfqheoffltbaii6c4gm2y`). On
Bluesky it is `@argestes.science`: profile record (banner `app/assets/banner.jpg`,
avatar from the logo), and a hello-world post with a link card
(`app/assets/card.jpg`). See `PLAN.md` for the ticked checklist and
`docs/architecture.md` §11 for what is actually built and the honest gaps.

Deploy the static client to the droplet: `bash scripts/deploy.sh` (rsyncs
`app/` → `/var/www/argestes`, installs `deploy/Caddyfile`, reloads Caddy, and
purges the Cloudflare cache when `CF_ZONE_ID`/`CF_API_EMAIL`/`CF_API_KEY` are set).
