#!/usr/bin/env python3
"""argestes dev server: serves the static viewer AND a /render endpoint that
compiles Typst -> self-contained themed HTML via the local typst CLI
(--features html). This is the dev-time HTML path; it moves client-side when
typst.ts WASM ships HTML serialization. Binds 0.0.0.0 so it is reachable off-box.

POST /render {"typst": "...", "title": "...", "authors": ["..."],
              "assets": {"figures/x.png": "<base64>", ...}} -> full HTML doc.
Assets are written into the temp manuscript dir so #image/#read/#include resolve
exactly as they do client-side (where typst.ts mounts blobs with mapShadow).
"""
import base64, json, re, subprocess, tempfile, html as htmlmod
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP = ROOT / "app"
SHARED = ROOT / "book_demo" / "shared.typ"
PORT = 8765

PAPER_CSS = """
main.content { max-width: 760px; margin: 0 auto; }
.byline { color: var(--muted); font-style: italic; margin-bottom: 2rem; }
math { font-size: 1.05em; }
"""

def _book_style():
    """Pull the book-css + google-fonts string literals out of shared.typ."""
    src = SHARED.read_text()
    css = re.search(r'#let book-css = "([^"]*)"', src, re.S).group(1)
    fonts = re.search(r'#let google-fonts = "([^"]*)"', src, re.S).group(1)
    return fonts + "\n" + css + "\n" + PAPER_CSS

def _safe_relpath(name):
    """Relative asset path inside the manuscript root; no escapes allowed."""
    parts = [s for s in str(name).replace("\\", "/").split("/") if s not in ("", ".")]
    if not parts or any(s == ".." for s in parts):
        raise ValueError(f"unsafe asset path: {name}")
    return "/".join(parts)

def render_html(typst, title, authors, assets=None):
    with tempfile.TemporaryDirectory() as td:
        td = Path(td)
        (td / "paper.typ").write_text(typst)
        for name, b64 in (assets or {}).items():
            dest = td / _safe_relpath(name)
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(base64.b64decode(b64))
        p = subprocess.run(
            ["typst", "compile", "--root", ".", "--features", "html", "-f", "html", "paper.typ"],
            cwd=td, capture_output=True, text=True, timeout=60)
        out = td / "paper.html"
        if not out.exists():
            raise RuntimeError(p.stderr[-800:] or "typst produced no HTML")
        doc = out.read_text()
    # inject the book theme + a title/byline header into the semantic HTML
    style = "<style>" + _book_style() + "</style>"
    doc = doc.replace("</head>", style + "</head>", 1)
    byline = htmlmod.escape(" · ".join(authors) if authors else "anonymous")
    header = f'<main class="content"><h1>{htmlmod.escape(title)}</h1><p class="byline">{byline}</p>'
    doc = doc.replace("<body>", "<body>" + header, 1)
    doc = doc.replace("</body>", "</main></body>", 1)
    return doc

class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(APP), **kw)

    def do_POST(self):
        if self.path != "/render":
            self.send_error(404); return
        try:
            n = int(self.headers.get("Content-Length", 0))
            body = json.loads(self.rfile.read(n))
            html = render_html(body["typst"], body.get("title", ""), body.get("authors", []),
                               body.get("assets"))
            data = html.encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except Exception as e:
            msg = str(e).encode()
            self.send_response(500)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", str(len(msg)))
            self.end_headers()
            self.wfile.write(msg)

    def log_message(self, fmt, *args):
        pass

if __name__ == "__main__":
    print(f"argestes dev server on http://0.0.0.0:{PORT} (app + /render)")
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
