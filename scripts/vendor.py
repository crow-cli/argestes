#!/usr/bin/env python3
"""Download the typst.ts compiler + renderer WASM into app/vendor (gitignored).
Run once after cloning; the viewer loads them locally."""
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VENDOR = ROOT / "app" / "vendor"
VENDOR.mkdir(parents=True, exist_ok=True)
VER = "0.7.0"
ASSETS = [
    ("typst-ts-web-compiler", "typst_ts_web_compiler_bg.wasm"),
    ("typst-ts-renderer", "typst_ts_renderer_bg.wasm"),
]
for pkg, name in ASSETS:
    dst = VENDOR / name
    if dst.exists():
        print(f"have {name} ({dst.stat().st_size} bytes)"); continue
    url = f"https://cdn.jsdelivr.net/npm/@myriaddreamin/{pkg}@{VER}/pkg/{name}"
    print(f"fetching {url}")
    with urllib.request.urlopen(url) as r:
        dst.write_bytes(r.read())
    print(f"wrote {dst} ({dst.stat().st_size} bytes)")

# typst-wasm 1.0.0 — the browser HTML exporter (Typst 0.15 compiled to a wasm
# component). Vendored under app/vendor/typst-wasm: engine, JS glue, nanotar
# (its only bare import), and the fonts the manuscripts use. The vendored
# index.js is patched: upstream's host `today` returns undefined, so
# `datetime.today()` fails with "unable to get the current date"; we answer
# with the browser clock (UTC) instead.
TW = "1.0.0"
TWDIR = VENDOR / "typst-wasm"
TW_FONTS = [
    "NewCM10-Regular.otf", "NewCM10-Bold.otf", "NewCM10-Italic.otf", "NewCM10-BoldItalic.otf",
    "NewCMMath-Regular.otf",
    "LibertinusSerif-Regular.otf", "LibertinusSerif-Bold.otf",
    "LibertinusSerif-Italic.otf", "LibertinusSerif-BoldItalic.otf",
    "DejaVuSansMono.ttf", "DejaVuSansMono-Bold.ttf",
]

def _get(url, dst):
    if dst.exists():
        print(f"have {dst.relative_to(VENDOR)} ({dst.stat().st_size} bytes)"); return
    dst.parent.mkdir(parents=True, exist_ok=True)
    print(f"fetching {url}")
    with urllib.request.urlopen(url) as r:
        dst.write_bytes(r.read())
    print(f"wrote {dst.relative_to(VENDOR)} ({dst.stat().st_size} bytes)")

for name in ["engine.core.wasm", "engine.core2.wasm", "engine.core3.wasm"]:
    _get(f"https://cdn.jsdelivr.net/npm/typst-wasm@{TW}/dist/engine/{name}", TWDIR / "engine" / name)
_get("https://cdn.jsdelivr.net/npm/nanotar@0.2.1/dist/index.mjs", TWDIR / "nanotar.mjs")
idx = TWDIR / "index.js"
if not idx.exists():
    with urllib.request.urlopen(f"https://cdn.jsdelivr.net/npm/typst-wasm@{TW}/dist/index.js") as r:
        src = r.read().decode()
    src = src.replace('from "nanotar"', 'from "./nanotar.mjs"')
    old = "\t\t\ttoday: () => void 0\n"
    new = ("\t\t\t// patched: upstream returns undefined, so `datetime.today()` fails with\n"
           "\t\t\t// \"unable to get the current date\". Supply the browser clock (UTC).\n"
           "\t\t\ttoday: (offset) => {\n"
           "\t\t\t\tconst d = new Date(Date.now() + Number(offset ?? 0) * 1000);\n"
           "\t\t\t\treturn { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };\n"
           "\t\t\t}\n")
    assert old in src, "typst-wasm index.js: host today hook not found (version drift?)"
    src = src.replace(old, new)
    idx.write_text(src)
    print(f"wrote typst-wasm/index.js ({len(src)} chars, patched)")
else:
    print("have typst-wasm/index.js")
for f in TW_FONTS:
    _get(f"https://cdn.jsdelivr.net/npm/@typst-wasm/fonts@{TW}/dist/files/{f}", TWDIR / "fonts" / f)
