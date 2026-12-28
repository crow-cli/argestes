//! MST inclusion / absence proof verification over a `sync.getRecord` CAR.
//!
//! The CAR roots at the repo commit; the commit's `data` link is the MST root.
//! Walking the tree by key order either lands on a leaf (inclusion) or ends at
//! an empty subtree link (absence). Every block is content-addressed, so the
//! proof is only valid if it hashes to the commit root the server claims.

use std::collections::HashSet;

use crate::car::{self, Car};
use crate::cbor::{self, Cbor};
use crate::cid;

pub struct Proof {
    pub car: Car,
    pub commit_cid: String,
    pub did: String,
    pub rev: String,
    pub data_root: String,
}

pub fn parse_proof(bytes: &[u8]) -> Option<Proof> {
    let car = car::parse_car(bytes)?;
    let commit_cid = car.roots.first()?.clone();
    let commit = cbor::decode(car.get(&commit_cid)?)?;
    let did = commit.get("did")?.as_text()?.to_string();
    let rev = commit.get("rev")?.as_text()?.to_string();
    if commit.get("version")?.as_int()? != 3 {
        return None;
    }
    let link = commit.get("data")?.as_link()?;
    let data_root = cid::cid_string_from_wire(link)?;
    Some(Proof { car, commit_cid, did, rev, data_root })
}

struct Node {
    l: Option<String>,
    entries: Vec<Entry>,
}

struct Entry {
    p: usize,
    k: Vec<u8>,
    v: String,
    t: Option<String>,
}

fn link_string(v: &Cbor) -> Option<String> {
    cid::cid_string_from_wire(v.as_link()?)
}

fn decode_node(data: &[u8]) -> Option<Node> {
    let node = cbor::decode(data)?;
    let l = match node.get("l") {
        None | Some(Cbor::Null) => None,
        Some(v) => Some(link_string(v)?),
    };
    let mut entries = Vec::new();
    for e in node.get("e")?.as_array()? {
        let p = usize::try_from(e.get("p")?.as_int()?).ok()?;
        let k = e.get("k")?.as_bytes()?.to_vec();
        let v = link_string(e.get("v")?)?;
        let t = match e.get("t") {
            None | Some(Cbor::Null) => None,
            Some(v) => Some(link_string(v)?),
        };
        entries.push(Entry { p, k, v, t });
    }
    Some(Node { l, entries })
}

/// A decoded MST node with full keys (prefix applied), for enumeration.
pub struct FullNode {
    pub l: Option<String>,
    pub entries: Vec<(String, String, Option<String>)>,
}

pub fn decode_full_node(data: &[u8]) -> Option<FullNode> {
    let node = cbor::decode(data)?;
    let l = match node.get("l") {
        None | Some(Cbor::Null) => None,
        Some(v) => Some(link_string(v)?),
    };
    let mut entries = Vec::new();
    let mut last = String::new();
    for e in node.get("e")?.as_array()? {
        let p = usize::try_from(e.get("p")?.as_int()?).ok()?;
        let suffix = std::str::from_utf8(e.get("k")?.as_bytes()?).ok()?;
        if p > last.len() {
            return None;
        }
        let full = format!("{}{}", &last[..p], suffix);
        if !last.is_empty() && full <= last {
            return None;
        }
        let v = link_string(e.get("v")?)?;
        let t = match e.get("t") {
            None | Some(Cbor::Null) => None,
            Some(v) => Some(link_string(v)?),
        };
        entries.push((full.clone(), v, t));
        last = full;
    }
    Some(FullNode { l, entries })
}

/// The record a `sync.getRecord` CAR proves for `key`: `{cid, value}` or None
/// if the proof is invalid or the key is absent. All blocks are hash-checked.
pub fn proof_record(car_bytes: &[u8], key: &str) -> Option<serde_json::Value> {
    let p = parse_proof(car_bytes)?;
    let v = match mst_walk(&p.car, &p.data_root, key) {
        Walk::Found(v) => v,
        _ => return None,
    };
    let val = cbor::decode(p.car.get(&v)?)?;
    Some(serde_json::json!({"cid": v, "value": cbor::to_json(&val)}))
}

enum Item {
    Tree(String),
    Leaf(String, String),
}

pub enum Walk {
    Found(String),
    Absent,
    Invalid,
}

/// Walk the MST for `key`, following only blocks present in the CAR.
pub fn mst_walk(car: &Car, root: &str, key: &str) -> Walk {
    let mut cid = root.to_string();
    let mut seen: HashSet<String> = HashSet::new();
    for _ in 0..64 {
        if !seen.insert(cid.clone()) {
            return Walk::Invalid;
        }
        let Some(data) = car.get(&cid) else { return Walk::Invalid };
        let Some(node) = decode_node(data) else { return Walk::Invalid };
        let mut items: Vec<Item> = Vec::new();
        if let Some(l) = &node.l {
            items.push(Item::Tree(l.clone()));
        }
        let mut last_key = String::new();
        for e in &node.entries {
            let Ok(suffix) = std::str::from_utf8(&e.k) else { return Walk::Invalid };
            if e.p > last_key.len() {
                return Walk::Invalid;
            }
            let full = format!("{}{}", &last_key[..e.p], suffix);
            // Node entries must be strictly increasing in key order.
            if !last_key.is_empty() && full <= last_key {
                return Walk::Invalid;
            }
            items.push(Item::Leaf(full.clone(), e.v.clone()));
            last_key = full;
            if let Some(t) = &e.t {
                items.push(Item::Tree(t.clone()));
            }
        }
        // First leaf >= key (same as atproto's findGtOrEqualLeafIndex).
        let mut hit = None;
        for (i, it) in items.iter().enumerate() {
            if let Item::Leaf(k, _) = it {
                if k.as_str() >= key {
                    hit = Some(i);
                    break;
                }
            }
        }
        match hit {
            Some(i) => {
                if let Item::Leaf(k, v) = &items[i] {
                    if k == key {
                        return Walk::Found(v.clone());
                    }
                }
                if i > 0 {
                    if let Item::Tree(c) = &items[i - 1] {
                        cid = c.clone();
                        continue;
                    }
                }
                return Walk::Absent;
            }
            None => {
                if let Some(Item::Tree(c)) = items.last() {
                    cid = c.clone();
                    continue;
                }
                return Walk::Absent;
            }
        }
    }
    Walk::Invalid
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn walks_a_real_inclusion_proof() {
        let bytes = include_bytes!("../tests/fixtures/proof-inclusion.car");
        let p = parse_proof(bytes).unwrap();
        assert_eq!(p.did, "did:plc:r6hrrgm7awxyqhzpmyiddbwu");
        assert_eq!(p.rev, "3n5qn5tp3o22o");
        match mst_walk(&p.car, &p.data_root, "net.bisks.protoxiv.paper/3n5qn3wsgak2o") {
            Walk::Found(v) => assert_eq!(v, "bafyreig6eukuxddrmt2tipppwi5kb4vsso3ietugqgeryaa3ccs2lfkhum"),
            _ => panic!("expected Found"),
        }
        assert!(matches!(mst_walk(&p.car, &p.data_root, "net.bisks.protoxiv.paper/3zzzzzzzzzzzz"), Walk::Absent));
    }

    #[test]
    fn walks_a_real_absence_proof() {
        let bytes = include_bytes!("../tests/fixtures/proof-absence.car");
        let p = parse_proof(bytes).unwrap();
        assert!(matches!(mst_walk(&p.car, &p.data_root, "net.bisks.protoxiv.paper/3zzzzzzzzzzzz"), Walk::Absent));
        assert!(matches!(mst_walk(&p.car, &p.data_root, "net.bisks.protoxiv.paper/3n5qn3wsgak2o"), Walk::Found(_)));
    }
}
