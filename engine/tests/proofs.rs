//! MST proof verification against real `sync.getRecord` CARs from the dev PDS.

use argestes_core::{proof_summary, verify_absence_proof, verify_inclusion_proof};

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
