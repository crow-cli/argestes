//! CID v1 (sha-256, base32lower) + binary encoding for DAG-CBOR links.

use sha2::{Digest, Sha256};

const B32: &[u8; 32] = b"abcdefghijklmnopqrstuvwxyz234567";

pub const CODEC_RAW: u64 = 0x55;
pub const CODEC_DAG_CBOR: u64 = 0x71;

pub fn b32_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity((data.len() * 8 + 4) / 5);
    let (mut acc, mut bits) = (0u32, 0u32);
    for &b in data {
        acc = (acc << 8) | b as u32;
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(B32[((acc >> bits) & 31) as usize] as char);
        }
    }
    if bits > 0 {
        out.push(B32[((acc << (5 - bits)) & 31) as usize] as char);
    }
    out
}

pub fn b32_decode(s: &str) -> Option<Vec<u8>> {
    let (mut acc, mut bits) = (0u32, 0u32);
    let mut out = Vec::with_capacity(s.len() * 5 / 8);
    for c in s.chars() {
        if c == '=' {
            continue;
        }
        let v = B32.iter().position(|&x| x as char == c)? as u32;
        acc = (acc << 5) | v;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push(((acc >> bits) & 0xff) as u8);
        }
    }
    Some(out)
}

fn write_varint(mut n: u64, out: &mut Vec<u8>) {
    loop {
        let b = (n & 0x7f) as u8;
        n >>= 7;
        if n == 0 {
            out.push(b);
            break;
        }
        out.push(b | 0x80);
    }
}

pub(crate) fn read_varint(b: &[u8]) -> Option<(u64, &[u8])> {
    let (mut n, mut shift) = (0u64, 0u32);
    for (i, &x) in b.iter().enumerate() {
        n |= ((x & 0x7f) as u64) << shift;
        if x & 0x80 == 0 {
            return Some((n, &b[i + 1..]));
        }
        shift += 7;
        if shift > 63 {
            return None;
        }
    }
    None
}

/// Binary CIDv1: version, codec, sha2-256 multihash.
pub fn cid_bytes_for(data: &[u8], codec: u64) -> Vec<u8> {
    let digest = Sha256::digest(data);
    let mut out = Vec::with_capacity(40);
    write_varint(1, &mut out);
    write_varint(codec, &mut out);
    write_varint(0x12, &mut out);
    write_varint(32, &mut out);
    out.extend_from_slice(&digest);
    out
}

pub fn cid_string_for(data: &[u8], codec: u64) -> String {
    format!("b{}", b32_encode(&cid_bytes_for(data, codec)))
}

pub fn cid_for_raw(data: &[u8]) -> String {
    cid_string_for(data, CODEC_RAW)
}

pub fn cid_for_dag_cbor(data: &[u8]) -> String {
    cid_string_for(data, CODEC_DAG_CBOR)
}

/// Decode a base32 CIDv1 string to its binary form (for DAG-CBOR tag 42).
pub fn cid_bytes(s: &str) -> Option<Vec<u8>> {
    let raw = b32_decode(s.strip_prefix('b')?)?;
    let (version, rest) = read_varint(&raw)?;
    if version != 1 {
        return None;
    }
    let (_codec, _) = read_varint(rest)?;
    Some(raw)
}

pub struct ParsedCid {
    pub codec: u64,
    pub digest: Vec<u8>,
}

pub fn parse_cid(s: &str) -> Option<ParsedCid> {
    let raw = b32_decode(s.strip_prefix('b')?)?;
    let (version, rest) = read_varint(&raw)?;
    if version != 1 {
        return None;
    }
    let (codec, rest) = read_varint(rest)?;
    let (mh, rest) = read_varint(rest)?;
    if mh != 0x12 {
        return None;
    }
    let (len, rest) = read_varint(rest)?;
    if len != 32 || rest.len() != 32 {
        return None;
    }
    Some(ParsedCid { codec, digest: rest.to_vec() })
}


/// A binary CID (no multibase prefix) as it appears in CAR files and CBOR links.
pub struct WireCid {
    pub codec: u64,
    pub digest: [u8; 32],
}

/// Parse a binary CID at the start of `b`; returns the parsed CID and how many
/// bytes it occupied. Supports CIDv1 with a sha2-256 multihash.
pub fn parse_wire_cid(b: &[u8]) -> Option<(WireCid, usize)> {
    let (version, rest) = read_varint(b)?;
    if version != 1 {
        return None;
    }
    let (codec, rest) = read_varint(rest)?;
    let (mh, rest) = read_varint(rest)?;
    if mh != 0x12 {
        return None;
    }
    let (len, rest) = read_varint(rest)?;
    if len != 32 || rest.len() < 32 {
        return None;
    }
    let consumed = b.len() - rest.len() + 32;
    let mut digest = [0u8; 32];
    digest.copy_from_slice(&rest[..32]);
    Some((WireCid { codec, digest }, consumed))
}

/// Turn a complete binary CID into the `b...` base32 string form.
pub fn cid_string_from_wire(raw: &[u8]) -> Option<String> {
    let (_, consumed) = parse_wire_cid(raw)?;
    if consumed != raw.len() {
        return None;
    }
    Some(format!("b{}", b32_encode(raw)))
}

/// Check bytes against a CID of the expected codec.
pub fn verify_with_codec(data: &[u8], cid: &str, codec: u64) -> bool {
    match parse_cid(cid) {
        Some(p) => p.codec == codec && p.digest.as_slice() == Sha256::digest(data).as_slice(),
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_raw_cid_vector() {
        assert_eq!(cid_for_raw(b""), "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku");
    }

    #[test]
    fn dag_cbor_cid_prefix() {
        // an empty map {0xa0} encodes as dag-cbor (0x71) -> bafyrei...
        let c = cid_for_dag_cbor(&[0xa0]);
        assert!(c.starts_with("bafyrei"), "got {c}");
    }

    #[test]
    fn roundtrip_and_verify() {
        let data = b"hello argestes";
        let c = cid_for_raw(data);
        assert!(verify_with_codec(data, &c, CODEC_RAW));
        assert!(!verify_with_codec(b"hello argestez", &c, CODEC_RAW));
        assert!(!verify_with_codec(data, &c, CODEC_DAG_CBOR));
        assert!(parse_cid(&c).is_some());
        assert!(parse_cid("not-a-cid").is_none());
        let raw = cid_bytes(&c).unwrap();
        assert_eq!(raw[0], 1);
        assert_eq!(raw[1], CODEC_RAW as u8);
    }

    #[test]
    fn base32_roundtrip() {
        for n in [0usize, 1, 5, 20, 36] {
            let data: Vec<u8> = (0..n).map(|i| (i as u8).wrapping_mul(37)).collect();
            let enc = b32_encode(&data);
            assert_eq!(b32_decode(&enc).unwrap(), data);
        }
    }
}
