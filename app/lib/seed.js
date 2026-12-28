// seed.js — static snapshot of a few papers for anonymous visitors. The
// public site is plain Caddy with no PDS behind it, so app/seed.json (built by
// scripts/build_seed.py from the dev PDS) carries records + asset blobs.
// app.js loads it only when no PDS is configured; a configured PDS takes over.
import { toPaper } from "./pds.js";

function b64Bytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function loadSeed() {
  const res = await fetch("./seed.json", { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`${res.status} seed.json`);
  const d = await res.json();
  const papers = (d.papers || [])
    .map(x => toPaper({ did: x.did, handle: x.handle, pds: "" }, x.uri, x.value, x.cid))
    .filter(Boolean);
  const blobs = new Map(Object.entries(d.blobs || {}).map(([cid, b64]) => [cid, b64Bytes(b64)]));
  return { papers, blobs, source: d.source || "", builtAt: d.builtAt || "" };
}
