//! Minimal CAR (Content Addressable aRchive) v1 reader.
//!
//! A CAR is: varint header length, DAG-CBOR header `{version: 1, roots: [CID]}`,
//! then repeated sections of `varint section length | binary CID | block bytes`.
//! Every block's bytes must hash to the digest in its CID — we check that while
//! parsing, so a CAR that parses is internally content-addressed.

use sha2::{Digest, Sha256};

use crate::cbor;
use crate::cid;

pub struct CarBlock {
    pub cid: String,
    pub data: Vec<u8>,
}

pub struct Car {
    pub roots: Vec<String>,
    pub blocks: Vec<CarBlock>,
}

impl Car {
    pub fn get(&self, cid: &str) -> Option<&[u8]> {
        self.blocks.iter().find(|b| b.cid == cid).map(|b| b.data.as_slice())
    }
}

pub fn parse_car(bytes: &[u8]) -> Option<Car> {
    let (hlen, rest) = cid::read_varint(bytes)?;
    let hlen = usize::try_from(hlen).ok()?;
    if hlen == 0 || rest.len() < hlen {
        return None;
    }
    let header = cbor::decode(&rest[..hlen])?;
    if header.get("version")?.as_int()? != 1 {
        return None;
    }
    let mut roots = Vec::new();
    for r in header.get("roots")?.as_array()? {
        let link = r.as_link()?;
        roots.push(cid::cid_string_from_wire(link)?);
    }
    let mut cur = &rest[hlen..];
    let mut blocks = Vec::new();
    while !cur.is_empty() {
        let (slen, rest2) = cid::read_varint(cur)?;
        let slen = usize::try_from(slen).ok()?;
        if slen == 0 || rest2.len() < slen {
            return None;
        }
        let sec = &rest2[..slen];
        let (wire, consumed) = cid::parse_wire_cid(sec)?;
        if consumed > sec.len() {
            return None;
        }
        let data = &sec[consumed..];
        if wire.digest.as_slice() != Sha256::digest(data).as_slice() {
            return None;
        }
        let cid_str = cid::cid_string_from_wire(&sec[..consumed])?;
        blocks.push(CarBlock { cid: cid_str, data: data.to_vec() });
        cur = &rest2[slen..];
    }
    Some(Car { roots, blocks })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_garbage() {
        assert!(parse_car(&[]).is_none());
        assert!(parse_car(b"not a car").is_none());
    }

    #[test]
    fn parses_real_proof_car() {
        let bytes = include_bytes!("../tests/fixtures/proof-inclusion.car");
        let car = parse_car(bytes).unwrap();
        assert_eq!(car.roots.len(), 1);
        assert_eq!(car.blocks.len(), 3);
        assert!(car.get(&car.roots[0]).is_some());
    }
}
