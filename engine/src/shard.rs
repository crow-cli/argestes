//! AKXS1 shard codec: the content-addressed bucket shard published as a blob
//! in a `science.argestes.shard` record.
//!
//! bucket(term) = u16_le(sha256(term)) % 256 = sha256(term)[0]. A shard for
//! bucket b carries a doc table (docs that have any term in b) and sorted
//! postings for every term whose bucket is b. Bytes are canonical: docs
//! sorted by AT-URI, terms sorted lexicographically, postings by doc id.

use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::cbor::b64_encode;
use crate::index::tokenize;

pub const MAGIC: &[u8; 5] = b"AKXS1";
pub const VERSION: u8 = 1;
pub const BUCKETS: usize = 256;
pub const BLOOM_BYTES: usize = 512;

const K1: f64 = 1.2;
const B: f64 = 0.75;

pub fn bucket_of(term: &str) -> u32 {
    // le16(sha256(term)) % 256 == low byte == sha256(term)[0]
    Sha256::digest(term.as_bytes())[0] as u32 % BUCKETS as u32
}

/// Sorted, deduplicated bucket ids for a query's terms.
pub fn buckets_for_query(query: &str) -> Vec<u32> {
    let mut v: Vec<u32> = tokenize(query).iter().map(|t| bucket_of(t)).collect();
    v.sort_unstable();
    v.dedup();
    v
}

#[derive(Serialize, Deserialize, Clone)]
pub struct DocIn {
    pub uri: String,
    pub cid: String,
    pub title: String,
    #[serde(default)]
    pub authors: Vec<String>,
    #[serde(default)]
    pub categories: Vec<String>,
    #[serde(default, rename = "createdAt")]
    pub created_at: i64,
    #[serde(default, rename = "abstract")]
    pub abstract_text: String,
    #[serde(default)]
    pub body: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ShardDoc {
    pub uri: String,
    pub cid: String,
    pub title: String,
    pub authors: Vec<String>,
    pub categories: Vec<String>,
    #[serde(rename = "createdAt")]
    pub created_at: i64,
    /// BM25 document length: 2*title terms + abstract terms + body terms.
    pub len: u32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Posting {
    pub doc: u32,
    pub tf: u32,
    /// 1 = title, 2 = abstract, 4 = body.
    pub mask: u8,
}

pub struct Shard {
    pub docs: Vec<ShardDoc>,
    pub terms: BTreeMap<String, Vec<Posting>>,
}

// --- varint / string helpers ------------------------------------------------
fn put_varint(out: &mut Vec<u8>, mut n: u64) {
    while n >= 0x80 {
        out.push((n as u8) | 0x80);
        n >>= 7;
    }
    out.push(n as u8);
}

fn put_str(out: &mut Vec<u8>, s: &str) {
    put_varint(out, s.len() as u64);
    out.extend_from_slice(s.as_bytes());
}

struct Rd<'a> {
    b: &'a [u8],
    i: usize,
}

impl<'a> Rd<'a> {
    fn varint(&mut self) -> Option<u64> {
        let mut n: u64 = 0;
        let mut shift = 0u32;
        loop {
            let byte = *self.b.get(self.i)?;
            self.i += 1;
            n |= ((byte & 0x7f) as u64) << shift;
            if byte & 0x80 == 0 {
                return Some(n);
            }
            shift += 7;
            if shift > 63 {
                return None;
            }
        }
    }
    fn byte(&mut self) -> Option<u8> {
        let b = *self.b.get(self.i)?;
        self.i += 1;
        Some(b)
    }
    fn string(&mut self) -> Option<String> {
        let n = usize::try_from(self.varint()?).ok()?;
        let end = self.i.checked_add(n)?;
        let s = std::str::from_utf8(self.b.get(self.i..end)?).ok()?.to_string();
        self.i = end;
        Some(s)
    }
    fn done(&self) -> bool {
        self.i == self.b.len()
    }
}

/// Encode a shard canonically: magic, version, doc count, term count, doc
/// table, then each term with its delta-coded postings.
pub fn encode(shard: &Shard) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(MAGIC);
    out.push(VERSION);
    put_varint(&mut out, shard.docs.len() as u64);
    put_varint(&mut out, shard.terms.len() as u64);
    for d in &shard.docs {
        put_str(&mut out, &d.uri);
        put_str(&mut out, &d.cid);
        put_str(&mut out, &d.title);
        put_varint(&mut out, d.authors.len() as u64);
        for a in &d.authors {
            put_str(&mut out, a);
        }
        put_varint(&mut out, d.categories.len() as u64);
        for c in &d.categories {
            put_str(&mut out, c);
        }
        put_varint(&mut out, d.created_at.max(0) as u64);
        put_varint(&mut out, d.len as u64);
    }
    for (term, ps) in &shard.terms {
        put_str(&mut out, term);
        put_varint(&mut out, ps.len() as u64);
        let mut prev = 0u32;
        for (i, p) in ps.iter().enumerate() {
            let d = if i == 0 { p.doc as u64 } else { (p.doc - prev) as u64 };
            put_varint(&mut out, d);
            prev = p.doc;
            put_varint(&mut out, p.tf as u64);
            out.push(p.mask);
        }
    }
    out
}

/// Decode and validate a shard: magic, version, strictly sorted doc table and
/// terms, increasing posting doc ids within range, no trailing bytes.
pub fn decode(bytes: &[u8]) -> Option<Shard> {
    if bytes.len() < MAGIC.len() + 1 || &bytes[..MAGIC.len()] != MAGIC || bytes[MAGIC.len()] != VERSION {
        return None;
    }
    let mut rd = Rd { b: bytes, i: MAGIC.len() + 1 };
    let n_docs = usize::try_from(rd.varint()?).ok()?;
    let n_terms = usize::try_from(rd.varint()?).ok()?;
    if n_docs > 1_000_000 || n_terms > 1_000_000 {
        return None;
    }
    let mut docs = Vec::with_capacity(n_docs);
    let mut last_uri = String::new();
    for _ in 0..n_docs {
        let uri = rd.string()?;
        if !last_uri.is_empty() && uri <= last_uri {
            return None;
        }
        last_uri = uri.clone();
        let cid = rd.string()?;
        let title = rd.string()?;
        let na = usize::try_from(rd.varint()?).ok()?;
        if na > 10_000 {
            return None;
        }
        let mut authors = Vec::with_capacity(na);
        for _ in 0..na {
            authors.push(rd.string()?);
        }
        let nc = usize::try_from(rd.varint()?).ok()?;
        if nc > 10_000 {
            return None;
        }
        let mut categories = Vec::with_capacity(nc);
        for _ in 0..nc {
            categories.push(rd.string()?);
        }
        let created_at = rd.varint()? as i64;
        let len = u32::try_from(rd.varint()?).ok()?;
        docs.push(ShardDoc { uri, cid, title, authors, categories, created_at, len });
    }
    let mut terms = BTreeMap::new();
    let mut last_term = String::new();
    for _ in 0..n_terms {
        let term = rd.string()?;
        if !last_term.is_empty() && term <= last_term {
            return None;
        }
        last_term = term.clone();
        let np = usize::try_from(rd.varint()?).ok()?;
        if np > n_docs.max(1) * 8 || np > 1_000_000 {
            return None;
        }
        let mut ps: Vec<Posting> = Vec::with_capacity(np);
        let mut prev = 0u32;
        for i in 0..np {
            let delta = u32::try_from(rd.varint()?).ok()?;
            let doc = if i == 0 { delta } else { prev.checked_add(delta)? };
            if doc as usize >= n_docs {
                return None;
            }
            let tf = u32::try_from(rd.varint()?).ok()?;
            let mask = rd.byte()?;
            if tf == 0 || (mask & !7) != 0 {
                return None;
            }
            ps.push(Posting { doc, tf, mask });
            prev = doc;
        }
        terms.insert(term, ps);
    }
    if !rd.done() {
        return None;
    }
    Some(Shard { docs, terms })
}

// --- build -------------------------------------------------------------------
struct Acc {
    tf: u32,
    mask: u8,
}

/// Build the non-empty bucket shards for a set of documents.
pub fn build_shards(docs_in: &[DocIn]) -> Vec<(u32, Shard)> {
    let mut docs_in: Vec<&DocIn> = docs_in.iter().collect();
    docs_in.sort_by(|a, b| a.uri.cmp(&b.uri));
    let mut lens: Vec<u32> = Vec::with_capacity(docs_in.len());
    // term -> (doc index -> acc)
    let mut postings: HashMap<String, BTreeMap<u32, Acc>> = HashMap::new();
    for (di, d) in docs_in.iter().enumerate() {
        let title_terms = tokenize(&d.title);
        let abs_terms = tokenize(&d.abstract_text);
        let body_terms = tokenize(&d.body);
        let len = 2 * title_terms.len() + abs_terms.len() + body_terms.len();
        lens.push(len as u32);
        for (terms, weight, mask) in [(&title_terms, 2u32, 1u8), (&abs_terms, 1, 2), (&body_terms, 1, 4)] {
            for t in terms.iter() {
                let e = postings.entry(t.clone()).or_default().entry(di as u32).or_insert(Acc { tf: 0, mask: 0 });
                e.tf += weight;
                e.mask |= mask;
            }
        }
    }
    // bucket -> term -> postings with bucket-local doc ids
    let mut per_bucket: BTreeMap<u32, BTreeMap<String, Vec<(u32, u32, u8)>>> = BTreeMap::new();
    for (term, by_doc) in &postings {
        let b = bucket_of(term);
        per_bucket.entry(b).or_default().insert(
            term.clone(),
            by_doc.iter().map(|(&di, a)| (di, a.tf, a.mask)).collect(),
        );
    }
    let mut out = Vec::new();
    for (b, terms) in per_bucket {
        // documents referenced by this bucket's postings, sorted by uri
        let mut used: Vec<u32> = terms.values().flatten().map(|x| x.0).collect();
        used.sort_unstable();
        used.dedup();
        let mut remap: HashMap<u32, u32> = HashMap::new();
        let mut docs = Vec::with_capacity(used.len());
        for (li, &di) in used.iter().enumerate() {
            remap.insert(di, li as u32);
            let d = docs_in[di as usize];
            docs.push(ShardDoc {
                uri: d.uri.clone(),
                cid: d.cid.clone(),
                title: d.title.clone(),
                authors: d.authors.clone(),
                categories: d.categories.clone(),
                created_at: d.created_at,
                len: lens[di as usize],
            });
        }
        let mut term_map: BTreeMap<String, Vec<Posting>> = BTreeMap::new();
        for (term, ps) in terms {
            let mut v: Vec<Posting> = ps
                .into_iter()
                .map(|(di, tf, mask)| Posting { doc: remap[&di], tf, mask })
                .collect();
            v.sort_by_key(|p| p.doc);
            term_map.insert(term, v);
        }
        out.push((b, Shard { docs, terms: term_map }));
    }
    out
}

/// 512-byte bloom over the terms in one shard.
pub fn bloom(terms: &BTreeMap<String, Vec<Posting>>) -> Vec<u8> {
    let mut bits = vec![0u8; BLOOM_BYTES];
    for term in terms.keys() {
        let h = Sha256::digest(term.as_bytes());
        let idx = (u16::from_be_bytes([h[1], h[2]]) as usize) % (BLOOM_BYTES * 8);
        bits[idx / 8] |= 1 << (idx % 8);
    }
    bits
}

#[derive(Serialize, Deserialize)]
pub struct Hit {
    pub uri: String,
    pub cid: String,
    pub title: String,
    pub score: f64,
}

/// BM25 over one shard, same constants as the local index.
pub fn search(shard: &Shard, query: &str, limit: u32) -> Vec<Hit> {
    let n = shard.docs.len();
    if n == 0 {
        return Vec::new();
    }
    let total: u64 = shard.docs.iter().map(|d| d.len as u64).sum();
    let avgdl = (total as f64 / n as f64).max(1.0);
    let mut seen = std::collections::HashSet::new();
    let mut scores: HashMap<u32, f64> = HashMap::new();
    for term in tokenize(query) {
        if !seen.insert(term.clone()) {
            continue;
        }
        let Some(ps) = shard.terms.get(&term) else { continue };
        let df = ps.len() as f64;
        let idf = ((n as f64 - df + 0.5) / (df + 0.5) + 1.0).ln();
        for p in ps {
            let dl = shard.docs[p.doc as usize].len as f64;
            let tf = p.tf as f64;
            let s = idf * (tf * (K1 + 1.0)) / (tf + K1 * (1.0 - B + B * dl / avgdl));
            *scores.entry(p.doc).or_insert(0.0) += s;
        }
    }
    let mut ranked: Vec<(u32, f64)> = scores.into_iter().collect();
    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(&b.0)));
    ranked.truncate(limit as usize);
    ranked
        .into_iter()
        .map(|(id, score)| {
            let d = &shard.docs[id as usize];
            Hit { uri: d.uri.clone(), cid: d.cid.clone(), title: d.title.clone(), score }
        })
        .collect()
}

// --- wasm-facing JSON helpers ------------------------------------------------

/// Build every non-empty bucket shard. JSON in: array of
/// `{uri, cid, title, authors, categories, createdAt, abstract, body}`.
/// JSON out: `[{bucket, summary:{docs,terms,bytes,avgLen}, blob:<b64>, bloom:<b64>}]`.
pub fn build_shards_json(docs_json: &str) -> String {
    let docs: Vec<DocIn> = match serde_json::from_str(docs_json) {
        Ok(d) => d,
        Err(_) => return "[]".to_string(),
    };
    let shards = build_shards(&docs);
    let mut out = Vec::new();
    for (b, sh) in shards {
        let bytes = encode(&sh);
        let total: u64 = sh.docs.iter().map(|d| d.len as u64).sum();
        let avg = if sh.docs.is_empty() { 0.0 } else { total as f64 / sh.docs.len() as f64 };
        out.push(serde_json::json!({
            "bucket": b,
            "summary": {
                "docs": sh.docs.len(),
                "terms": sh.terms.len(),
                "bytes": bytes.len(),
                "avgLen": avg.round() as i64,
            },
            "blob": b64_encode(&bytes),
            "bloom": b64_encode(&bloom(&sh.terms)),
        }));
    }
    serde_json::to_string(&out).unwrap_or_else(|_| "[]".to_string())
}

/// Search a shard blob (AKXS1 bytes) and return hits as JSON:
/// `[{uri, cid, title, score}]`.
pub fn search_json(shard_bytes: &[u8], query: &str, limit: u32) -> String {
    match decode(shard_bytes) {
        Some(sh) => serde_json::to_string(&search(&sh, query, limit)).unwrap_or_else(|_| "[]".to_string()),
        None => "[]".to_string(),
    }
}

/// Validate a shard blob and return `{docs, terms, bytes}` or "{}".
pub fn summary_json(shard_bytes: &[u8]) -> String {
    match decode(shard_bytes) {
        Some(sh) => serde_json::json!({
            "docs": sh.docs.len(),
            "terms": sh.terms.len(),
            "bytes": shard_bytes.len(),
        })
        .to_string(),
        None => "{}".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn docs() -> Vec<DocIn> {
        vec![
            DocIn {
                uri: "at://did:a/net.bisks.protoxiv.paper/r1".into(),
                cid: "bafyreia".into(),
                title: "Figures as Blobs".into(),
                authors: vec!["Alice".into()],
                categories: vec!["cs.DC".into()],
                created_at: 1700000000000,
                abstract_text: "binary assets in atproto records".into(),
                body: "figures stored as blobs verified by cid".into(),
            },
            DocIn {
                uri: "at://did:b/net.bisks.protoxiv.paper/r2".into(),
                cid: "bafyreib".into(),
                title: "Hop Search".into(),
                authors: vec!["Bob".into()],
                categories: vec![],
                created_at: 1700000001000,
                abstract_text: "search across pds hops".into(),
                body: "merkle repos and proofs".into(),
            },
            DocIn {
                uri: "at://did:c/net.bisks.protoxiv.paper/r3".into(),
                cid: "bafyreic".into(),
                title: "Distributed Index".into(),
                authors: vec![],
                categories: vec!["cs.IR".into()],
                created_at: 1700000002000,
                abstract_text: "shards of a merkle tree index".into(),
                body: "bucket records with proofs".into(),
            },
        ]
    }

    #[test]
    fn bucket_is_stable() {
        assert_eq!(bucket_of("blob"), Sha256::digest(b"blob")[0] as u32);
        assert_eq!(bucket_of("blob"), bucket_of("blob"));
        let bq = buckets_for_query("blob search blob");
        assert!(bq.len() <= 2 && bq.windows(2).all(|w| w[0] < w[1]), "{bq:?}");
    }

    #[test]
    fn build_encode_decode_roundtrip() {
        let shards = build_shards(&docs());
        assert!(!shards.is_empty());
        let mut total_terms = 0;
        for (b, sh) in &shards {
            let bytes = encode(sh);
            let back = decode(&bytes).expect("decodes");
            assert_eq!(back.docs, sh.docs);
            assert_eq!(back.terms, sh.terms);
            assert_eq!(encode(&back), bytes, "canonical bytes");
            // every term in the shard really belongs to this bucket
            for t in back.terms.keys() {
                assert_eq!(bucket_of(t), *b);
            }
            total_terms += back.terms.len();
        }
        // union of buckets = deduplicated term set
        let mut all_terms = std::collections::HashSet::new();
        for d in docs() {
            for t in tokenize(&d.title) { all_terms.insert(t); }
            for t in tokenize(&d.abstract_text) { all_terms.insert(t); }
            for t in tokenize(&d.body) { all_terms.insert(t); }
        }
        assert_eq!(total_terms, all_terms.len());
    }

    #[test]
    fn search_over_shard_finds_the_doc() {
        for (b, sh) in build_shards(&docs()) {
            let q = "blob";
            if buckets_for_query(q).contains(&b) {
                let hits = search(&sh, q, 10);
                assert!(!hits.is_empty());
                assert_eq!(hits[0].uri, "at://did:a/net.bisks.protoxiv.paper/r1");
                let js: Vec<Hit> = serde_json::from_str(&search_json(&encode(&sh), q, 10)).unwrap();
                assert_eq!(js[0].uri, hits[0].uri);
            }
        }
    }

    #[test]
    fn rejects_garbage_and_truncation() {
        let sh = build_shards(&docs());
        let bytes = encode(&sh[0].1);
        assert!(decode(&bytes).is_some());
        assert!(decode(&bytes[..bytes.len() - 1]).is_none());
        assert!(decode(b"AKXS1").is_none());
        assert!(decode(b"nope").is_none());
        let mut bad = bytes.clone();
        let n = bad.len();
        bad[n - 1] ^= 0xff;
        // still parses or fails; either way not the original shard
        if let Some(x) = decode(&bad) {
            assert_ne!(encode(&x), bytes);
        }
    }

    #[test]
    fn bloom_has_the_terms() {
        let sh = build_shards(&docs());
        let (_, s) = &sh[0];
        let bits = bloom(&s.terms);
        assert_eq!(bits.len(), BLOOM_BYTES);
        for t in s.terms.keys() {
            let h = Sha256::digest(t.as_bytes());
            let idx = (u16::from_be_bytes([h[1], h[2]]) as usize) % (BLOOM_BYTES * 8);
            assert!(bits[idx / 8] & (1 << (idx % 8)) != 0);
        }
    }
}
