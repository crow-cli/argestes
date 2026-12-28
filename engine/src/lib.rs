//! argestes-core — the client-side engine for argestes.science.
//!
//! Everything the thin client needs to trust and search atproto data locally:
//! CID parsing/verification (sha-256, base32), canonical DAG-CBOR encoding so
//! a record's CID can be checked against the PDS's claim, and a BM25 index.

mod cbor;
mod cid;
mod index;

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
