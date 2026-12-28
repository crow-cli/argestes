//! Canonical DAG-CBOR encoder for atproto record values (as JSON from XRPC).
//!
//! Supports the atproto data model: maps (canonical key order: byte length,
//! then lexicographic), arrays, strings, integers (minimal), float64, bool,
//! null, and the two special forms: `{"$link": "<cid>"}` (tag 42 CID link)
//! and blob maps (which contain a `ref` link).

use serde_json::Value;

fn write_head(major: u8, n: u64, out: &mut Vec<u8>) {
    let m = major << 5;
    if n < 24 {
        out.push(m | n as u8);
    } else if n <= 0xff {
        out.push(m | 24);
        out.push(n as u8);
    } else if n <= 0xffff {
        out.push(m | 25);
        out.extend_from_slice(&(n as u16).to_be_bytes());
    } else if n <= 0xffff_ffff {
        out.push(m | 26);
        out.extend_from_slice(&(n as u32).to_be_bytes());
    } else {
        out.push(m | 27);
        out.extend_from_slice(&n.to_be_bytes());
    }
}

fn write_int(i: i64, out: &mut Vec<u8>) {
    if i >= 0 {
        write_head(0, i as u64, out);
    } else {
        write_head(1, (-1 - i) as u64, out);
    }
}

fn write_link(cid: &str, out: &mut Vec<u8>) -> bool {
    match crate::cid::cid_bytes(cid) {
        Some(bytes) => {
            // tag 42, byte string 0x00 || binary CID
            out.push(0xd8);
            out.push(0x2a);
            write_head(2, (bytes.len() + 1) as u64, out);
            out.push(0x00);
            out.extend_from_slice(&bytes);
            true
        }
        None => false,
    }
}

fn write_value(v: &Value, out: &mut Vec<u8>) -> bool {
    match v {
        Value::Null => out.push(0xf6),
        Value::Bool(b) => out.push(if *b { 0xf5 } else { 0xf4 }),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                write_int(i, out);
            } else if let Some(u) = n.as_u64() {
                write_head(0, u, out);
            } else if let Some(f) = n.as_f64() {
                out.push(0xfb);
                out.extend_from_slice(&f.to_bits().to_be_bytes());
            } else {
                return false;
            }
        }
        Value::String(s) => {
            write_head(3, s.len() as u64, out);
            out.extend_from_slice(s.as_bytes());
        }
        Value::Array(a) => {
            write_head(4, a.len() as u64, out);
            for x in a {
                if !write_value(x, out) {
                    return false;
                }
            }
        }
        Value::Object(m) => {
            // {"$link": "<cid>"} — single-key link object.
            if m.len() == 1 {
                if let Some(Value::String(s)) = m.get("$link") {
                    return write_link(s, out);
                }
            }
            let mut keys: Vec<&String> = m.keys().collect();
            keys.sort_by(|a, b| {
                a.len().cmp(&b.len()).then_with(|| a.as_bytes().cmp(b.as_bytes()))
            });
            write_head(5, keys.len() as u64, out);
            for k in keys {
                write_head(3, k.len() as u64, out);
                out.extend_from_slice(k.as_bytes());
                if !write_value(&m[k], out) {
                    return false;
                }
            }
        }
    }
    true
}

/// Canonical DAG-CBOR encoding of a JSON record value. None if the value
/// contains something DAG-CBOR cannot represent (e.g. a bad CID string).
pub fn encode_dag_cbor(v: &Value) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    if write_value(v, &mut out) {
        Some(out)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn primitives() {
        let cases: Vec<(Value, Vec<u8>)> = vec![
            (json!(null), vec![0xf6]),
            (json!(false), vec![0xf4]),
            (json!(true), vec![0xf5]),
            (json!(0), vec![0x00]),
            (json!(23), vec![0x17]),
            (json!(24), vec![0x18, 0x18]),
            (json!(-1), vec![0x20]),
            (json!(1000000), vec![0x1a, 0x00, 0x0f, 0x42, 0x40]),
            (json!(""), vec![0x60]),
            (json!("arg"), vec![0x63, b'a', b'r', b'g']),
        ];
        for (v, want) in cases {
            assert_eq!(encode_dag_cbor(&v).unwrap(), want, "value {v}");
        }
    }

    #[test]
    fn map_keys_sorted_length_first() {
        // {"bb": 1, "a": 2, "cc": 3} -> keys: "a" (len 1), then "bb", "cc"
        let v = json!({"bb": 1, "a": 2, "cc": 3});
        let got = encode_dag_cbor(&v).unwrap();
        let want = vec![
            0xa3, // map(3)
            0x61, b'a', 0x02,
            0x62, b'b', b'b', 0x01,
            0x62, b'c', b'c', 0x03,
        ];
        assert_eq!(got, want);
    }

    #[test]
    fn float_is_float64() {
        let v = json!({"x": 1.5});
        let got = encode_dag_cbor(&v).unwrap();
        // map(1), "x", 0xfb + f64 bits of 1.5
        assert_eq!(&got[0..2], &[0xa1, 0x61]);
        assert_eq!(got[2], b'x');
        assert_eq!(got[3], 0xfb);
        assert_eq!(&got[4..12], &1.5f64.to_bits().to_be_bytes());
    }

    #[test]
    fn link_encodes_tag_42() {
        // raw CID of "hi" from cid.rs
        let c = crate::cid::cid_for_raw(b"hi");
        let v = json!({"$link": c});
        let got = encode_dag_cbor(&v).unwrap();
        assert_eq!(got[0], 0xd8);
        assert_eq!(got[1], 0x2a);
        assert_eq!(got[2], 0x58); // byte string, 1 additional byte for length
        assert_eq!(got[3], 37); // 1 + 36 bytes
        assert_eq!(got[4], 0x00);
        assert_eq!(format!("b{}", crate::cid::b32_encode(&got[5..])), c);
    }
}
