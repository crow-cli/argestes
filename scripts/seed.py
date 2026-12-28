#!/usr/bin/env python3
"""Create dev accounts on the local PDS and seed paper records.
Credentials are written to pds/accounts.json (gitignored). Idempotent:
re-running reuses accounts and skips records that already exist."""
import asyncio, json, mimetypes, secrets, sys
from datetime import datetime, timezone
from pathlib import Path
import httpx

ROOT = Path(__file__).resolve().parent.parent
PDS = "http://localhost:2583"
COLLECTION = "net.bisks.protoxiv.paper"
ACCTS = ROOT / "pds" / "accounts.json"

PAPERS = [
    dict(file="hop-search.typ", handle="alice.test",
         title="Hop Search over Merkle Repos",
         authors=["Alice Example"],
         categories=["cs.DC", "cs.IR"],
         abstract="A browser-resident search strategy for a distributed preprint "
                  "index on atproto: PDS-hop traversal over Merkle repos with "
                  "cached frontiers as warm starts."),
    dict(file="distributed-index.typ", handle="bob.test",
         title="A Note on Distributed Preprint Indexing",
         authors=["Bob Example"],
         categories=["cs.DC"],
         abstract="A minimal client-side architecture for a machine-friendly "
                  "preprint index on atproto; articles are Typst source in "
                  "authors' PDSes, rendered in-browser."),
    dict(file="figures-as-blobs.typ", handle="alice.test",
         title="Figures as Blobs: Binary Assets in atproto Preprint Records",
         authors=["Alice Example"],
         categories=["cs.DC", "cs.GR"],
         abstract="A preprint is a record in the author's own PDS, but a paper is "
                  "not only text: figures, data tables and appendices are stored as "
                  "atproto blobs referenced from the record's assets map and mounted "
                  "by path in the reader's Typst compiler.",
         # record path -> local file under papers/
         assets={
             "figures/how-a-figure-travels.png": "assets/how-a-figure-travels.png",
             "data/asset-sizes.csv": "assets/asset-sizes.csv",
             "chapters/closing.typ": "assets/closing.typ",
         }),
]

async def wait_ready(c):
    for _ in range(60):
        try:
            r = await c.get(f"{PDS}/xrpc/com.atproto.server.describeServer")
            if r.status_code == 200:
                return r.json()
        except httpx.HTTPError:
            pass
        await asyncio.sleep(1)
    raise SystemExit("PDS never became ready")

async def ensure_account(c, handle, store):
    if handle in store:
        return store[handle]
    password = secrets.token_hex(12)
    r = await c.post(f"{PDS}/xrpc/com.atproto.server.createAccount", json={
        "handle": handle, "email": f"{handle.split('.')[0]}@example.com",
        "password": password,
    })
    if r.status_code != 200:
        raise SystemExit(f"createAccount {handle}: {r.status_code} {r.text}")
    j = r.json()
    store[handle] = {"did": j["did"], "handle": handle, "password": password,
                     "accessJwt": j["accessJwt"]}
    return store[handle]

async def session(c, acct):
    r = await c.post(f"{PDS}/xrpc/com.atproto.server.createSession", json={
        "identifier": acct["handle"], "password": acct["password"]})
    r.raise_for_status()
    acct["accessJwt"] = r.json()["accessJwt"]
    return acct["accessJwt"]

async def main():
    store = json.loads(ACCTS.read_text()) if ACCTS.exists() else {}
    async with httpx.AsyncClient(timeout=30) as c:
        desc = await wait_ready(c)
        print("PDS ready:", desc.get("did"), "| inviteRequired:", desc.get("inviteCodeRequired"))
        for handle in ["alice.test", "bob.test"]:
            a = await ensure_account(c, handle, store)
            print("account:", a["handle"], "->", a["did"])
        ACCTS.write_text(json.dumps(store, indent=2))

        for p in PAPERS:
            acct = store[p["handle"]]
            token = await session(c, acct)
            src = (ROOT / "papers" / p["file"]).read_text()
            # skip if this title already present
            lr = await c.get(f"{PDS}/xrpc/com.atproto.repo.listRecords",
                             params={"repo": acct["did"], "collection": COLLECTION, "limit": 100})
            existing = [r["value"].get("title") for r in lr.json().get("records", [])]
            if p["title"] in existing:
                print("exists, skip:", p["title"]); continue
            assets = {}
            for rel, local in (p.get("assets") or {}).items():
                data = (ROOT / "papers" / local).read_bytes()
                mime = mimetypes.guess_type(local)[0] or "application/octet-stream"
                ur = await c.post(f"{PDS}/xrpc/com.atproto.repo.uploadBlob",
                    headers={"Authorization": f"Bearer {token}", "Content-Type": mime},
                    content=data)
                if ur.status_code != 200:
                    raise SystemExit(f"uploadBlob {rel}: {ur.status_code} {ur.text}")
                assets[rel] = ur.json()["blob"]
                print("uploaded asset:", rel, assets[rel]["ref"]["$link"][:24] + "…", len(data), "bytes")
            rec = {"title": p["title"], "authors": p["authors"],
                   "abstract": p["abstract"], "categories": p["categories"],
                   "typst": src, "createdAt": datetime.now(timezone.utc).isoformat()}
            if assets:
                rec["assets"] = assets
            r = await c.post(f"{PDS}/xrpc/com.atproto.repo.createRecord",
                headers={"Authorization": f"Bearer {token}"},
                json={"repo": acct["did"], "collection": COLLECTION, "record": rec})
            if r.status_code != 200:
                raise SystemExit(f"createRecord: {r.status_code} {r.text}")
            print("seeded:", p["title"], "->", r.json()["uri"])
    print("done")

asyncio.run(main())
