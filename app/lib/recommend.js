// recommend.js — local-only reading profile + query-less recommendations.
// The profile never leaves this browser (localStorage); no telemetry.
const KEY = "argestes:profile";

function empty() { return { terms: {}, authors: {}, categories: {}, seen: [] }; }

export function getProfile() {
  try { const p = JSON.parse(localStorage.getItem(KEY) || "null"); return p && p.terms ? p : empty(); }
  catch (_) { return empty(); }
}

export function clearProfile() { localStorage.removeItem(KEY); }

// Record that a paper was opened: bump its authors/categories and term weights
// (title terms x3, abstract terms x1) using the engine's tokenizer.
export function noteView(eng, paper) {
  const p = getProfile();
  p.seen = [paper.uri, ...p.seen.filter(u => u !== paper.uri)].slice(0, 50);
  const addText = (text, w) => {
    let toks = [];
    try { toks = eng ? JSON.parse(eng.tokenize_text(text || "")) : String(text || "").toLowerCase().split(/\W+/).filter(Boolean); }
    catch (_) {}
    for (const t of toks) p.terms[t] = (p.terms[t] || 0) + w;
  };
  addText(paper.title, 3);
  addText(paper.abstract, 1);
  for (const a of paper.authors || []) p.authors[a] = (p.authors[a] || 0) + 1;
  for (const c of paper.categories || []) p.categories[c] = (p.categories[c] || 0) + 1;
  // keep the top 120 terms by weight so the profile stays small
  const top = Object.entries(p.terms).sort((a, b) => b[1] - a[1]).slice(0, 120);
  p.terms = Object.fromEntries(top);
  try { localStorage.setItem(KEY, JSON.stringify(p)); } catch (_) {}
}

// Query-less recommendations over the local corpus: BM25 against the profile
// terms + recency + author affinity + category affinity. Returns
// [{paper, score, reason}] sorted best-first.
export function recommend(eng, papers, limit = 3) {
  const p = getProfile();
  const seen = new Set(p.seen);
  const unseen = papers.filter(x => !seen.has(x.uri));
  const terms = Object.entries(p.terms).sort((a, b) => b[1] - a[1]).slice(0, 24).map(x => x[0]);
  if (!unseen.length || !terms.length || !eng) return [];
  const bm = new Map();
  try {
    for (const h of JSON.parse(eng.search(terms.join(" "), 100))) bm.set(`${h.did}/${h.rkey}`, h.score);
  } catch (_) {}
  const maxBm = Math.max(1e-9, ...bm.values());
  const now = Date.now();
  const scored = [];
  for (const x of unseen) {
    const b = (bm.get(`${x.did}/${x.rkey}`) || 0) / maxBm;
    const ageDays = Math.max(0, (now - (x.createdAt || 0)) / 86400000);
    const recency = Math.exp(-ageDays / 365) * 0.35;
    let auth = 0, cat = 0, reason = "";
    for (const a of x.authors || []) if (p.authors[a]) { auth += Math.min(1, p.authors[a] / 3) * 0.6; reason = `author · ${a}`; break; }
    for (const c of x.categories || []) if (p.categories[c]) { cat += Math.min(1, p.categories[c] / 3) * 0.4; if (!reason) reason = `category · ${c}`; }
    const score = b + recency + auth + cat;
    if (!reason && b > 0.05) reason = "matching terms";
    if (score > 0.05) scored.push({ paper: x, score, reason });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}
