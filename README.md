# arkxiv

A machine-friendly preprint index on atproto — working name (arkheion + arxiv).
Articles are **Typst source stored as records in authors' own PDSes**; a
lightweight client renders them in the browser. No central database. This repo
is the local-first foundation: a dev PDS in Docker plus a record viewer that
compiles real Typst to SVG client-side.

It mirrors [protoxiv.bisks.net](https://protoxiv.bisks.net/) and reads/writes the
same record collection (`net.bisks.protoxiv.paper`) so it interoperates with the
existing network, but renders with the **real Typst compiler** (typst.ts WASM)
rather than protoxiv's hand-written markup approximation — so `#import`,
`#show`, templates like [arkheion](https://typst.app/universe/package/arkheion/),
figures and math all render faithfully.

## Architecture

A paper is one record:

```
{ title, authors[], abstract, categories[], typst, createdAt }
```

- **Storage** — the record lives in the author's repo; the repo is a signed
  Merkle search tree. The AT-URI is a stable citation.
- **Discovery** — `com.atproto.sync.listRepos` on a PDS (local) or
  `com.atproto.sync.listReposByCollection` on a relay (network) names every repo
  holding the collection; each repo's PDS is read directly.
- **Rendering** — typst.ts compiles the `typst` source to SVG in the browser.
  The compiler + renderer WASM are vendored under `app/vendor/`.

## What is built and verified (milestone 1)

- Local PDS (`ghcr.io/bluesky-social/pds`) in Docker, dev mode, `.test` handles.
- Seed script creates `alice.test` / `bob.test` and writes two paper records.
- Viewer (`app/`): paper list with client-side filter, paper view (rendered /
  source / record tabs), repo browser, raw record view.
- Verified in a real browser: both a self-contained paper and one importing
  `@preview/arkheion` compile and render — headings, justified text, inline and
  display math, numbered sections, lists, inline code.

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

# 5. serve the viewer
uv --project ~/.agents/skills/use-uv run python -m http.server 8765 --directory app
#    open http://localhost:8765
```

The PDS listens on `http://localhost:2583`. Dev accounts get real `did:plc`
documents whose `#atproto_pds` service points back at `http://localhost:2583`,
so standard identity resolution (plc.directory) works and lands on the local PDS.
Credentials are written to `pds/accounts.json` (gitignored).

## Roadmap

1. **Local PDS + record viewer** — done (this commit).
2. **Submit + search** — a submit flow (write a record from the browser) and a
   client-side search index. Move scoring/ranking into a WASM binary.
3. **Distributed index** — PDS-hop traversal over the repo graph; the site is a
   thin cache of query frontiers so similar queries warm-start. Distribute index
   shards back into PDS records.
4. **Agent surface** — an MCP-based CLI so agents can upload papers and query the
   index programmatically.

## Honest gaps

- **HTML export.** The user wants HTML versions of every article. Typst's native
  HTML export is experimental and not yet exposed in released typst.ts WASM
  (upstream PR #894 is open). Today we render **SVG** (full visual fidelity, real
  text nodes). Switch to native HTML once upstream ships it, or build the WASM
  from that branch. The record itself is already machine-readable Typst source.
- **Runtime CDN.** The JS wrapper loads from esm.sh and default fonts / Universe
  packages fetch from a CDN at runtime. WASM is vendored; fonts/packages are not
  yet. Vendor them for fully offline operation.
- **Local discovery only.** The viewer reads one configured PDS via
  `sync.listRepos`. Relay-based network discovery and Jetstream live updates are
  the next step (protoxiv's `lib/papers.js` is the reference).
