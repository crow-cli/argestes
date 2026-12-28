# vendor-editor

Rebuilds the vendored CodeMirror 6 bundle at `app/vendor/editor/cm.js`.

    cd scripts/vendor-editor && bun install
    bun build entry.js --format=esm --target=browser --minify --outfile=../../app/vendor/editor/cm.js

`app/vendor/` is gitignored (same as the Typst WASM): the bundle ships with
`scripts/deploy.sh` and a local build, so the app stays build-free and
local-first — no CDN at runtime, one copy of @codemirror/state and
@lezer/highlight (duplicate module instances break lezer tag identity in
highlighting; that is what broke the esm.sh importmap attempt).
