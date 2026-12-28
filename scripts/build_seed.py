#!/usr/bin/env python3
"""Snapshot the dev PDS's seeded papers into app/seed.json.

argestes.science is a static Caddy site with no PDS behind it, so anonymous
visitors get a small snapshot of the seeded papers (records + asset blobs)
served as a plain static file. The client loads it only when no PDS is
configured (see app/lib/seed.js). Probe records created by browser tests
("Delta Crawl Test", "Second Delta Probe", "Third Delta Probe") are skipped.
Run: uv --project ~/.agents/skills/use-uv run python scripts/build_seed.py
"""
import asyncio, base64, json, os
from datetime import datetime, timezone
from pathlib import Path
import httpx

ROOT = Path(__file__).resolve().parent.parent
PDS = os.environ.get("PDS", "http://localhost:2583")
COLLECTION = "net.bisks.protoxiv.paper"
OUT = ROOT / "app" / "seed.json"
PROBE_TITLES = {"Delta Crawl Test", "Second Delta Probe", "Third Delta Probe"}


async def main():
    async with httpx.AsyncClient(timeout=30) as c:
        repos = (await c.get(f"{PDS}/xrpc/com.atproto.sync.listRepos", params={"limit": 100})).json()["repos"]
        papers, blobs = [], {}
        for r in repos:
            desc = (await c.get(f"{PDS}/xrpc/com.atproto.repo.describeRepo",
                                params={"repo": r["did"]})).json()
            handle = desc.get("handle") or r["did"]
            recs = (await c.get(f"{PDS}/xrpc/com.atproto.repo.listRecords",
                                params={"repo": r["did"], "collection": COLLECTION, "limit": 100})).json().get("records", [])
            for rec in recs:
                v = rec["value"]
                if v.get("title") in PROBE_TITLES:
                    continue
                for a in (v.get("assets") or {}).values():
                    cid = (a.get("ref") or {}).get("$link")
                    if cid and cid not in blobs:
                        b = await c.get(f"{PDS}/xrpc/com.atproto.sync.getBlob",
                                        params={"did": r["did"], "cid": cid})
                        b.raise_for_status()
                        blobs[cid] = base64.b64encode(b.content).decode()
                papers.append({"did": r["did"], "handle": handle, "uri": rec["uri"],
                               "cid": rec["cid"], "value": v})
        papers.sort(key=lambda p: p["value"].get("createdAt", ""), reverse=True)
        out = {"source": PDS, "builtAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
               "papers": papers, "blobs": blobs}
        OUT.write_text(json.dumps(out, indent=1) + "\n")
        print(f"{OUT.relative_to(ROOT)}: {len(papers)} papers, {len(blobs)} blobs, {OUT.stat().st_size} B")
        for p in papers:
            print("  -", p["value"]["title"][:60], "·", p["handle"])


if __name__ == "__main__":
    asyncio.run(main())
