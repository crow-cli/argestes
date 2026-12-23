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
