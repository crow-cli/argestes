//! argestes-core — the client-side engine for argestes.science.
//!
//! Everything the thin client needs to trust and search atproto data locally:
//! CID parsing/verification (sha-256, base32), canonical DAG-CBOR encoding so
//! a record's CID can be checked against the PDS's claim, and a BM25 index.

mod car;
mod cbor;
mod cid;
mod index;
mod proof;
mod repo;

use wasm_bindgen::prelude::*;

pub use index::SearchIndex;

/// CIDv1 (raw codec) for blob bytes.
#[wasm_bindgen]
pub fn cid_for_raw(data: &[u8]) -> String {
    cid::cid_for_raw(data)
}

/// CIDv1 (dag-cbor codec) for encoded bytes.
#[wasm_bindgen]
pub fn cid_for_dag_cbor(data: &[u8]) -> String {
    cid::cid_for_dag_cbor(data)
}

/// Verify blob bytes against a raw-codec CID.
#[wasm_bindgen]
pub fn verify_raw_cid(data: &[u8], cid: &str) -> bool {
    cid::verify_with_codec(data, cid, cid::CODEC_RAW)
}

/// Canonically DAG-CBOR-encode a JSON record value and check it hashes to
/// `cid` (the cid a PDS returns alongside the record).
#[wasm_bindgen]
pub fn verify_record_cid(value_json: &str, cid: &str) -> bool {
    let v: serde_json::Value = match serde_json::from_str(value_json) {
        Ok(v) => v,
        Err(_) => return false,
    };
    match cbor::encode_dag_cbor(&v) {
        Some(bytes) => cid::verify_with_codec(&bytes, cid, cid::CODEC_DAG_CBOR),
        None => false,
    }
}

/// Encode a JSON record value to canonical DAG-CBOR bytes (for inspection/tests).
#[wasm_bindgen]
pub fn encode_dag_cbor_json(value_json: &str) -> Option<Vec<u8>> {
    serde_json::from_str::<serde_json::Value>(value_json).ok().and_then(|v| cbor::encode_dag_cbor(&v))
}

/// Verify a `com.atproto.sync.getRecord` CAR proves `key` maps to
/// `expected_value_cid` under the commit root (and the record block is present).
#[wasm_bindgen]
pub fn verify_inclusion_proof(car_bytes: &[u8], key: &str, expected_value_cid: &str) -> bool {
    match proof::parse_proof(car_bytes) {
        Some(p) => match proof::mst_walk(&p.car, &p.data_root, key) {
            proof::Walk::Found(v) => v == expected_value_cid && p.car.get(&v).is_some(),
            _ => false,
        },
        None => false,
    }
}

/// Verify a `sync.getRecord` CAR (for a missing rkey) proves `key` is absent.
#[wasm_bindgen]
pub fn verify_absence_proof(car_bytes: &[u8], key: &str) -> bool {
    match proof::parse_proof(car_bytes) {
        Some(p) => matches!(proof::mst_walk(&p.car, &p.data_root, key), proof::Walk::Absent),
        None => false,
    }
}

/// Parse a `sync.getRepo` CAR (full or `since=rev` diff) into JSON:
/// `{did, rev, root, commit, records:[{collection, rkey, key, cid, value}], missing:[key]}`.
/// Every block in the CAR is hash-checked against its CID before use.
#[wasm_bindgen]
pub fn parse_repo_diff(car_bytes: &[u8]) -> String {
    repo::parse_repo_diff(car_bytes)
        .map(|v| v.to_string())
        .unwrap_or_else(|| "{}".to_string())
}

/// Summary of a proof CAR as JSON, or "{}" if it does not parse.
#[wasm_bindgen]
pub fn proof_summary(car_bytes: &[u8]) -> String {
    match proof::parse_proof(car_bytes) {
        Some(p) => serde_json::json!({
            "did": p.did,
            "rev": p.rev,
            "commit": p.commit_cid,
            "root": p.data_root,
            "blocks": p.car.blocks.len(),
        })
        .to_string(),
        None => "{}".to_string(),
    }
}
