//! Parse a `com.atproto.sync.getRepo` CAR — full repo or `since=rev` diff —
//! into the records whose blocks travel in it.
//!
//! The CAR root is the signed commit; its `data` link is the MST root. Every
//! block in the CAR hashes to its CID (checked by `car::parse_car`). Nodes
//! present in a diff CAR are exactly the changed ones; entries whose value
//! block is absent are unchanged (or deleted) and are reported in `missing`.

use std::collections::HashSet;

use serde_json::{json, Value};

use crate::cbor;
use crate::proof;

pub fn parse_repo_diff(bytes: &[u8]) -> Option<Value> {
    let p = proof::parse_proof(bytes)?;
    let car = &p.car;
    let mut seen: HashSet<String> = HashSet::new();
    let mut stack = vec![p.data_root.clone()];
    let mut records = Vec::new();
    let mut missing = Vec::new();
    while let Some(cid) = stack.pop() {
        if !seen.insert(cid.clone()) {
            continue;
        }
        let Some(data) = car.get(&cid) else { continue };
        let Some(node) = proof::decode_full_node(data) else { continue };
        if let Some(l) = node.l {
            stack.push(l);
        }
        for (key, value_cid, subtree) in node.entries {
            if let Some(t) = subtree {
                stack.push(t);
            }
            let Some(block) = car.get(&value_cid) else {
                missing.push(Value::String(key));
                continue;
            };
            let Some(val) = cbor::decode(block) else { continue };
            let (collection, rkey) = match key.split_once('/') {
                Some(x) => x,
                None => continue,
            };
            records.push(json!({
                "collection": collection,
                "rkey": rkey,
                "key": key,
                "cid": value_cid,
                "value": cbor::to_json(&val),
            }));
        }
    }
    records.sort_by(|a, b| a["key"].as_str().cmp(&b["key"].as_str()));
    Some(json!({
        "did": p.did,
        "rev": p.rev,
        "root": p.data_root,
        "commit": p.commit_cid,
        "records": records,
        "missing": missing,
    }))
}
