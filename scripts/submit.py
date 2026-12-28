#!/usr/bin/env python3
"""argestes submission: publish a Typst manuscript directory to a PDS.

Like arXiv, a submission is a directory with a root manuscript file; unlike
arXiv, the database is an atproto repository the author owns. argestes accepts
only Typst manuscripts: the directory must contain `main.typ`. Every other file
in the directory (figures, .csv/.json data, included .typ chapters) is uploaded
as an atproto blob and referenced from the record's `assets` map, exactly as
the viewer's Typst renderer expects.

Usage:
    submit.py DIR --handle alice.test --title "..." [--authors "A; B"]
              [--categories cs.DC,cs.IR] [--abstract "..."] [--abstract-file F]
              [--pds http://localhost:2583] [--rkey RKEY]
"""
import argparse, asyncio, json, mimetypes, sys
from datetime import datetime, timezone
from pathlib import Path
import httpx

ROOT = Path(__file__).resolve().parent.parent
COLLECTION = "net.bisks.protoxiv.paper"
ACCTS = ROOT / "pds" / "accounts.json"

def fail(msg):
    sys.exit(f"argestes submit: {msg}")

def collect_assets(d: Path):
    """Every file under d except main.typ, as (record path, local path)."""
    out = []
    for p in sorted(d.rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(d).as_posix()
        if rel == "main.typ":
            continue
        if any(part.startswith(".") or part == "__pycache__" for part in rel.split("/")):
            continue
        out.append((rel, p))
    return out

async def main():
    ap = argparse.ArgumentParser(description="submit a Typst manuscript to argestes (PDS-backed)")
    ap.add_argument("dir", help="manuscript directory containing main.typ")
    ap.add_argument("--handle", required=True, help="author account handle, e.g. alice.test")
    ap.add_argument("--title", required=True)
    ap.add_argument("--authors", default="", help='semicolon-separated, e.g. "Alice Example; Bob Example"')
    ap.add_argument("--categories", default="", help="comma-separated, e.g. cs.DC,cs.IR")
    ap.add_argument("--abstract", default="")
    ap.add_argument("--abstract-file", default="")
    ap.add_argument("--pds", default="http://localhost:2583")
    ap.add_argument("--rkey", default="", help="replace an existing record with this rkey")
    a = ap.parse_args()

    d = Path(a.dir).resolve()
    if not d.is_dir():
        fail(f"not a directory: {d}")
    main_typ = d / "main.typ"
    if not main_typ.is_file():
        typ_files = sorted(p.name for p in d.glob("*.typ"))
        hint = f" (found {', '.join(typ_files)})" if typ_files else ""
        fail(f"argestes accepts only Typst manuscripts: put the root file at main.typ{hint}")

    abstract = Path(a.abstract_file).read_text().strip() if a.abstract_file else a.abstract
    authors = [s.strip() for s in a.authors.split(";") if s.strip()]
    categories = [s.strip() for s in a.categories.split(",") if s.strip()]
    if not authors:
        fail("--authors is required (semicolon-separated)")

    try:
        store = json.loads(ACCTS.read_text())
    except FileNotFoundError:
        fail(f"no accounts file at {ACCTS}; run scripts/seed.py first")
    acct = store.get(a.handle)
    if not acct:
        fail(f"no local account for {a.handle}; have: {', '.join(sorted(store))}")

    async with httpx.AsyncClient(timeout=120) as c:
        r = await c.post(f"{a.pds}/xrpc/com.atproto.server.createSession",
                         json={"identifier": acct["handle"], "password": acct["password"]})
        if r.status_code != 200:
            fail(f"createSession: {r.status_code} {r.text[:200]}")
        tok = r.json()["accessJwt"]
        did = r.json()["did"]
        auth = {"Authorization": f"Bearer {tok}"}

        srv = (await c.get(f"{a.pds}/xrpc/com.atproto.server.describeServer")).json()
        limit = srv.get("blobUploadLimit") or 5 * 1024 * 1024

        assets = {}
        total = 0
        for rel, path in collect_assets(d):
            data = path.read_bytes()
            if len(data) > limit:
                fail(f"asset {rel} is {len(data)} bytes, over the PDS blob limit of {limit}")
            mime = mimetypes.guess_type(rel)[0] or "application/octet-stream"
            ur = await c.post(f"{a.pds}/xrpc/com.atproto.repo.uploadBlob",
                              headers={**auth, "Content-Type": mime}, content=data)
            if ur.status_code != 200:
                fail(f"uploadBlob {rel}: {ur.status_code} {ur.text[:200]}")
            assets[rel] = ur.json()["blob"]
            total += len(data)
            print(f"  asset {rel}: {len(data)} B {mime} -> {assets[rel]['ref']['$link']}")

        rec = {
            "title": a.title, "authors": authors, "abstract": abstract,
            "categories": categories, "typst": main_typ.read_text(),
            "createdAt": datetime.now(timezone.utc).isoformat(),
        }
        if assets:
            rec["assets"] = assets

        if a.rkey:
            r = await c.post(f"{a.pds}/xrpc/com.atproto.repo.putRecord", headers=auth,
                             json={"repo": did, "collection": COLLECTION, "rkey": a.rkey, "record": rec})
        else:
            r = await c.post(f"{a.pds}/xrpc/com.atproto.repo.createRecord", headers=auth,
                             json={"repo": did, "collection": COLLECTION, "record": rec})
        if r.status_code != 200:
            fail(f"record write: {r.status_code} {r.text[:300]}")
        uri = r.json()["uri"]
        n = len(rec["typst"])
        print(f"published {uri}")
        print(f"  {len(rec['typst'])} chars typst, {len(assets)} asset(s), {total} asset bytes")

if __name__ == "__main__":
    asyncio.run(main())
