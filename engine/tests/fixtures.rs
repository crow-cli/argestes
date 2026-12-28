//! Verify against real records and blobs from the dev PDS (captured 2026-12-28).

use argestes_core::{cid_for_raw, verify_raw_cid, verify_record_cid};
use serde_json::Value;

#[test]
fn verifies_real_pds_record_cids() {
    for f in ["figures-as-blobs", "hop-search"] {
        let txt = std::fs::read_to_string(format!("tests/fixtures/{f}.json")).unwrap();
        let j: Value = serde_json::from_str(&txt).unwrap();
        let cid = j["cid"].as_str().unwrap();
        let val = serde_json::to_string(&j["value"]).unwrap();
        assert!(verify_record_cid(&val, cid), "{f}: real record cid should verify");

        let mut v2 = j["value"].clone();
        v2["title"] = Value::String("tampered".into());
        let val2 = serde_json::to_string(&v2).unwrap();
        assert!(!verify_record_cid(&val2, cid), "{f}: tampered value must fail");
    }
}

#[test]
fn verifies_real_blob_cid() {
    let bytes = include_bytes!("../../papers/assets/how-a-figure-travels.png");
    let cid = "bafkreigzt77xxwcbstkeialjbxp5fi4um5fwadhyz4m76xzwgvc5t73d64";
    assert_eq!(cid_for_raw(bytes), cid);
    assert!(verify_raw_cid(bytes, cid));
    assert!(!verify_raw_cid(b"nope", cid));
}
