//! Local BM25 search index (in WASM memory).
//!
//! Documents are the paper records the client crawls from a PDS: (did, rkey,
//! title, body). Titles are boosted 2x. Query terms are deduplicated; a
//! document's score is the usual BM25 sum.

use serde::Serialize;
use std::collections::{HashMap, HashSet};
use wasm_bindgen::prelude::*;

const K1: f64 = 1.2;
const B: f64 = 0.75;

#[derive(Serialize)]
struct Hit {
    did: String,
    rkey: String,
    title: String,
    score: f64,
}

struct Doc {
    did: String,
    rkey: String,
    title: String,
    len: u32,
}

#[wasm_bindgen]
pub struct SearchIndex {
    docs: Vec<Doc>,
    postings: HashMap<String, Vec<(u32, u32)>>,
    df: HashMap<String, u32>,
    total_len: u64,
}

pub(crate) fn tokenize(s: &str) -> Vec<String> {
    s.split(|c: char| !c.is_alphanumeric())
        .filter(|t| !t.is_empty())
        .map(|t| {
            let mut t = t.to_lowercase();
            // crude English plural fold ("blobs" -> "blob") so a query in the
            // singular matches the common plural in abstracts.
            if t.len() > 3 && t.ends_with('s') && !t.ends_with("ss") {
                t.pop();
            }
            t
        })
        .collect()
}

#[wasm_bindgen]
impl SearchIndex {
    #[wasm_bindgen(constructor)]
    pub fn new() -> SearchIndex {
        SearchIndex {
            docs: Vec::new(),
            postings: HashMap::new(),
            df: HashMap::new(),
            total_len: 0,
        }
    }

    /// Add a document; returns its numeric id.
    pub fn add_doc(&mut self, did: &str, rkey: &str, title: &str, body: &str) -> u32 {
        let id = self.docs.len() as u32;
        let title_terms = tokenize(title);
        let body_terms = tokenize(body);
        let len = body_terms.len() + 2 * title_terms.len();

        let mut tf: HashMap<String, u32> = HashMap::new();
        for t in body_terms {
            *tf.entry(t).or_insert(0) += 1;
        }
        for t in title_terms {
            *tf.entry(t).or_insert(0) += 2;
        }
        for (term, count) in &tf {
            self.postings.entry(term.clone()).or_default().push((id, *count));
            *self.df.entry(term.clone()).or_insert(0) += 1;
        }
        self.docs.push(Doc {
            did: did.to_string(),
            rkey: rkey.to_string(),
            title: title.to_string(),
            len: len as u32,
        });
        self.total_len += len as u64;
        id
    }

    /// Query the index; returns a JSON array of {did, rkey, title, score}
    /// sorted by descending score.
    pub fn search(&self, query: &str, limit: u32) -> String {
        let n = self.docs.len();
        if n == 0 {
            return "[]".to_string();
        }
        let avgdl = (self.total_len as f64 / n as f64).max(1.0);
        let mut seen: HashSet<String> = HashSet::new();
        let mut scores: HashMap<u32, f64> = HashMap::new();
        for term in tokenize(query) {
            if !seen.insert(term.clone()) {
                continue;
            }
            let (postings, df) = match (self.postings.get(&term), self.df.get(&term)) {
                (Some(p), Some(&df)) => (p, df as f64),
                _ => continue,
            };
            let idf = ((n as f64 - df + 0.5) / (df + 0.5) + 1.0).ln();
            for &(doc_id, tf) in postings {
                let dl = self.docs[doc_id as usize].len as f64;
                let tf = tf as f64;
                let s = idf * (tf * (K1 + 1.0)) / (tf + K1 * (1.0 - B + B * dl / avgdl));
                *scores.entry(doc_id).or_insert(0.0) += s;
            }
        }
        let mut ranked: Vec<(u32, f64)> = scores.into_iter().collect();
        ranked.sort_by(|a, b| {
            b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(&b.0))
        });
        ranked.truncate(limit as usize);
        let hits: Vec<Hit> = ranked
            .into_iter()
            .map(|(id, score)| {
                let d = &self.docs[id as usize];
                Hit { did: d.did.clone(), rkey: d.rkey.clone(), title: d.title.clone(), score }
            })
            .collect();
        serde_json::to_string(&hits).unwrap_or_else(|_| "[]".to_string())
    }

    pub fn doc_count(&self) -> u32 {
        self.docs.len() as u32
    }

    pub fn term_count(&self) -> u32 {
        self.postings.len() as u32
    }

    pub fn clear(&mut self) {
        self.docs.clear();
        self.postings.clear();
        self.df.clear();
        self.total_len = 0;
    }
}

impl Default for SearchIndex {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranks_the_right_doc() {
        let mut ix = SearchIndex::new();
        ix.add_doc("did:a", "r1", "Figures as Blobs", "binary assets in atproto records");
        ix.add_doc("did:b", "r2", "Hop Search", "search across pds hops");
        ix.add_doc("did:c", "r3", "Distributed Index", "shards of a merkle tree index");
        let out = ix.search("blob", 10);
        assert!(out.contains("\"did\":\"did:a\""), "{out}");
        assert!(!out.contains("did:b"));
        let out2 = ix.search("search", 10);
        assert!(out2.contains("did:b"));
        assert_eq!(ix.doc_count(), 3);
        assert!(ix.term_count() > 0);
        assert_eq!(ix.search("zzzzz", 10), "[]");
    }

    #[test]
    fn title_boost_and_duplicate_terms() {
        let mut ix = SearchIndex::new();
        ix.add_doc("did:a", "r1", "alpha", "beta gamma delta epsilon zeta eta theta");
        ix.add_doc("did:b", "r2", "beta", "alpha");
        let out = ix.search("alpha", 10);
        let v: Vec<serde_json::Value> = serde_json::from_str(&out).unwrap();
        assert_eq!(v.len(), 2);
        // doc b has "alpha" in the body once, doc a in the title (2x) but longer
        assert!(v[0]["score"].as_f64().unwrap() > 0.0);
        let dup = ix.search("beta beta beta", 10);
        let v2: Vec<serde_json::Value> = serde_json::from_str(&dup).unwrap();
        assert!(!v2.is_empty());
    }

    #[test]
    fn empty_index() {
        let ix = SearchIndex::new();
        assert_eq!(ix.search("anything", 5), "[]");
        assert_eq!(ix.doc_count(), 0);
    }
}
