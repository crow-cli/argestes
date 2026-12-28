//! MST proof verification against real `sync.getRecord` CARs from the dev PDS.

use argestes_core::{parse_repo_diff, proof_record, proof_summary, verify_absence_proof, verify_inclusion_proof, verify_record_cid};

const KEY: &str = "net.bisks.protoxiv.paper/3n5qn3wsgak2o";
const VCID: &str = "bafyreig6eukuxddrmt2tipppwi5kb4vsso3ietugqgeryaa3ccs2lfkhum";
const ABSENT: &str = "net.bisks.protoxiv.paper/3zzzzzzzzzzzz";

#[test]
fn inclusion_proof_verifies_and_tamper_fails() {
    let car = std::fs::read("tests/fixtures/proof-inclusion.car").unwrap();
    assert!(verify_inclusion_proof(&car, KEY, VCID));
    assert!(!verify_inclusion_proof(&car, KEY, "bafyreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"));
    assert!(!verify_inclusion_proof(&car, ABSENT, VCID));

    // flip one byte inside the record block -> block hash no longer matches its CID
    let mut bad = car.clone();
    let n = bad.len();
    bad[n - 10] ^= 0xff;
    assert!(!verify_inclusion_proof(&bad, KEY, VCID));

    let s = proof_summary(&car);
    assert!(s.contains("\"did\":\"did:plc:r6hrrgm7awxyqhzpmyiddbwu\""), "{s}");
    assert!(s.contains("\"blocks\":3"), "{s}");
}

#[test]
fn absence_proof_verifies() {
    let car = std::fs::read("tests/fixtures/proof-absence.car").unwrap();
    assert!(verify_absence_proof(&car, ABSENT));
    assert!(!verify_absence_proof(&car, KEY));
}


#[test]
fn repo_diff_car_yields_the_new_record() {
    // real sync.getRepo?since=<rev> diff CAR captured after submit.py added one paper
    let car = std::fs::read("tests/fixtures/diff-1.car").unwrap();
    let diff: serde_json::Value = serde_json::from_str(&parse_repo_diff(&car)).unwrap();
    assert_eq!(diff["did"], "did:plc:lig32gjd66xlkku7x2re3vks");
    assert_eq!(diff["rev"], "3n5qsgdo7kc2o");
    let recs = diff["records"].as_array().unwrap();
    assert_eq!(recs.len(), 1, "{diff}");
    let rec = &recs[0];
    assert_eq!(rec["collection"], "net.bisks.protoxiv.paper");
    assert_eq!(rec["rkey"], "3n5qsgdo3nc2o");
    assert_eq!(rec["value"]["title"], "Delta Crawl Test");
    let cid = rec["cid"].as_str().unwrap();
    // the decoded value re-encodes to the same CID the MST entry points at
    assert!(verify_record_cid(&rec["value"].to_string(), cid), "{rec}");
    // garbage fails closed
    assert_eq!(parse_repo_diff(b"not a car"), "{}");
}


#[test]
fn proof_record_returns_the_verified_value() {
    let car = std::fs::read("tests/fixtures/proof-inclusion.car").unwrap();
    let v: serde_json::Value = serde_json::from_str(&proof_record(&car, KEY)).unwrap();
    assert_eq!(v["cid"], VCID);
    assert!(v["value"]["title"].as_str().unwrap().contains("Figures"), "{v}");
    assert!(verify_record_cid(&v["value"].to_string(), VCID));
    // absent key -> "{}"
    let abs = std::fs::read("tests/fixtures/proof-absence.car").unwrap();
    assert_eq!(proof_record(&abs, ABSENT), "{}");
    // tampered record block -> "{}"
    let mut bad = car.clone();
    let n = bad.len();
    bad[n - 10] ^= 0xff;
    assert_eq!(proof_record(&bad, KEY), "{}");
}
