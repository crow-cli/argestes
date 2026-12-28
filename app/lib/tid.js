// tid.js — atproto record keys (TIDs): 13 chars of base32-sortable, a
// 64-bit value = 53-bit microsecond timestamp << 10 | clock id. Sortable by
// time, generated client-side so a new draft/paper gets its rkey before any
// network call (putRecord then runs with swapRecord=null: create-only).
const S32 = "234567abcdefghijklmnopqrstuvwxyz";

export function tid(nowMs = Date.now()) {
  const clockid = BigInt(Math.floor(Math.random() * 1024));
  let v = (BigInt(nowMs) * 1000n << 10n) | (clockid << 1n);
  let s = "";
  for (let i = 0; i < 13; i++) { s = S32[Number(v & 31n)] + s; v >>= 5n; }
  return s;
}
