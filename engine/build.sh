#!/usr/bin/env bash
# Build argestes-core for the browser and drop the glue + wasm into app/engine.
set -euo pipefail
cd "$(dirname "$0")"
cargo test
cargo build --release --target wasm32-unknown-unknown
mkdir -p ../app/engine
wasm-bindgen --target web --out-dir ../app/engine --out-name argestes_core \
  target/wasm32-unknown-unknown/release/argestes_core.wasm
ls -la ../app/engine
