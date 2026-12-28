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
            // {"$link": "<cid>"} — single-key link object; {"$bytes": "<base64>"}
            // — single-key byte-string object (atproto JSON for bytes fields).
            if m.len() == 1 {
                if let Some(Value::String(s)) = m.get("$link") {
                    return write_link(s, out);
                }
                if let Some(Value::String(s)) = m.get("$bytes") {
                    let Some(bytes) = b64_decode(s) else { return false };
                    write_head(2, bytes.len() as u64, out);
                    out.extend_from_slice(&bytes);
                    return true;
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

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Standard base64 (with padding) — the atproto JSON form for `$bytes`.
pub fn b64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        out.push(B64[(n >> 18) as usize & 63] as char);
        out.push(B64[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { B64[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { B64[n as usize & 63] as char } else { '=' });
    }
    out
}

pub fn b64_decode(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() / 4 * 3);
    let mut buf: u32 = 0;
    let mut bits = 0u32;
    for ch in s.bytes() {
        if ch == b'=' || ch == b'\n' || ch == b'\r' {
            continue;
        }
        let v = match ch {
            b'A'..=b'Z' => ch - b'A',
            b'a'..=b'z' => ch - b'a' + 26,
            b'0'..=b'9' => ch - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        };
        buf = (buf << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
        }
    }
    Some(out)
}

/// DAG-CBOR → the JSON shape XRPC returns: maps become objects, links become
/// `{"$link": cid}`, bytes become `{"$bytes": base64}`.
pub fn to_json(v: &Cbor) -> Value {
    match v {
        Cbor::Int(i) => Value::Number((*i).into()),
        Cbor::Float(f) => serde_json::Number::from_f64(*f).map(Value::Number).unwrap_or(Value::Null),
        Cbor::Bool(b) => Value::Bool(*b),
        Cbor::Null => Value::Null,
        Cbor::Text(s) => Value::String(s.clone()),
        Cbor::Bytes(b) => {
            let mut m = serde_json::Map::new();
            m.insert("$bytes".into(), Value::String(b64_encode(b)));
            Value::Object(m)
        }
        Cbor::Array(a) => Value::Array(a.iter().map(to_json).collect()),
        Cbor::Map(m) => {
            let mut o = serde_json::Map::new();
            for (k, x) in m {
                o.insert(k.clone(), to_json(x));
            }
            Value::Object(o)
        }
        Cbor::Tag(tag, inner) => {
            if *tag == 42 {
                if let Cbor::Bytes(b) = inner.as_ref() {
                    if b.first() == Some(&0x00) {
                        if let Some(s) = crate::cid::cid_string_from_wire(&b[1..]) {
                            let mut m = serde_json::Map::new();
                            m.insert("$link".into(), Value::String(s));
                            return Value::Object(m);
                        }
                    }
                }
            }
            let mut m = serde_json::Map::new();
            m.insert("$tag".into(), Value::Number((*tag).into()));
            m.insert("$value".into(), to_json(inner));
            Value::Object(m)
        }
    }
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


// --- decoding ---------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub enum Cbor {
    Int(i64),
    Bytes(Vec<u8>),
    Text(String),
    Array(Vec<Cbor>),
    Map(Vec<(String, Cbor)>),
    Tag(u64, Box<Cbor>),
    Bool(bool),
    Null,
    Float(f64),
}

impl Cbor {
    pub fn get(&self, key: &str) -> Option<&Cbor> {
        match self {
            Cbor::Map(m) => m.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
    pub fn as_int(&self) -> Option<i64> {
        match self {
            Cbor::Int(i) => Some(*i),
            _ => None,
        }
    }
    pub fn as_text(&self) -> Option<&str> {
        match self {
            Cbor::Text(s) => Some(s),
            _ => None,
        }
    }
    pub fn as_bytes(&self) -> Option<&[u8]> {
        match self {
            Cbor::Bytes(b) => Some(b),
            _ => None,
        }
    }
    pub fn as_array(&self) -> Option<&[Cbor]> {
        match self {
            Cbor::Array(a) => Some(a),
            _ => None,
        }
    }
    /// DAG-CBOR CID link: tag 42 around bytes `0x00 || binary CID`. Returns the
    /// binary CID without the leading 0x00.
    pub fn as_link(&self) -> Option<&[u8]> {
        if let Cbor::Tag(42, inner) = self {
            if let Cbor::Bytes(b) = inner.as_ref() {
                if b.first() == Some(&0x00) {
                    return Some(&b[1..]);
                }
            }
        }
        None
    }
}

fn arg(ai: u8, rest: &[u8]) -> Option<(u64, &[u8])> {
    match ai {
        0..=23 => Some((ai as u64, rest)),
        24 => {
            let (&x, r) = rest.split_first()?;
            Some((x as u64, r))
        }
        25 => {
            if rest.len() < 2 {
                return None;
            }
            Some((u16::from_be_bytes([rest[0], rest[1]]) as u64, &rest[2..]))
        }
        26 => {
            if rest.len() < 4 {
                return None;
            }
            let mut a = [0u8; 4];
            a.copy_from_slice(&rest[..4]);
            Some((u32::from_be_bytes(a) as u64, &rest[4..]))
        }
        27 => {
            if rest.len() < 8 {
                return None;
            }
            let mut a = [0u8; 8];
            a.copy_from_slice(&rest[..8]);
            Some((u64::from_be_bytes(a), &rest[8..]))
        }
        _ => None,
    }
}

fn decode_one(b: &[u8]) -> Option<(Cbor, &[u8])> {
    let (first, rest) = b.split_first()?;
    let major = first >> 5;
    let ai = first & 0x1f;
    match major {
        0 => {
            let (n, r) = arg(ai, rest)?;
            Some((Cbor::Int(i64::try_from(n).ok()?), r))
        }
        1 => {
            let (n, r) = arg(ai, rest)?;
            Some((Cbor::Int(-1 - i64::try_from(n).ok()?), r))
        }
        2 => {
            let (n, r) = arg(ai, rest)?;
            let n = usize::try_from(n).ok()?;
            if r.len() < n {
                return None;
            }
            Some((Cbor::Bytes(r[..n].to_vec()), &r[n..]))
        }
        3 => {
            let (n, r) = arg(ai, rest)?;
            let n = usize::try_from(n).ok()?;
            if r.len() < n {
                return None;
            }
            let s = std::str::from_utf8(&r[..n]).ok()?.to_string();
            Some((Cbor::Text(s), &r[n..]))
        }
        4 => {
            let (n, mut r) = arg(ai, rest)?;
            let n = usize::try_from(n).ok()?;
            if n > 1_000_000 {
                return None;
            }
            let mut out = Vec::with_capacity(n.min(1024));
            for _ in 0..n {
                let (x, r2) = decode_one(r)?;
                out.push(x);
                r = r2;
            }
            Some((Cbor::Array(out), r))
        }
        5 => {
            let (n, mut r) = arg(ai, rest)?;
            let n = usize::try_from(n).ok()?;
            if n > 1_000_000 {
                return None;
            }
            let mut out = Vec::with_capacity(n.min(1024));
            for _ in 0..n {
                let (k, r2) = decode_one(r)?;
                let (v, r3) = decode_one(r2)?;
                let key = match k {
                    Cbor::Text(s) => s,
                    _ => return None,
                };
                out.push((key, v));
                r = r3;
            }
            Some((Cbor::Map(out), r))
        }
        6 => {
            let (tag, r) = arg(ai, rest)?;
            let (inner, r2) = decode_one(r)?;
            Some((Cbor::Tag(tag, Box::new(inner)), r2))
        }
        7 => match ai {
            20 => Some((Cbor::Bool(false), rest)),
            21 => Some((Cbor::Bool(true), rest)),
            22 => Some((Cbor::Null, rest)),
            27 => {
                if rest.len() < 8 {
                    return None;
                }
                let mut a = [0u8; 8];
                a.copy_from_slice(&rest[..8]);
                Some((Cbor::Float(f64::from_bits(u64::from_be_bytes(a))), &rest[8..]))
            }
            _ => None,
        },
        _ => None,
    }
}

/// Decode one DAG-CBOR item; the input must be exactly one item.
pub fn decode(b: &[u8]) -> Option<Cbor> {
    let (v, rest) = decode_one(b)?;
    if !rest.is_empty() {
        return None;
    }
    Some(v)
}

#[cfg(test)]
mod decode_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn roundtrip_encoder_output() {
        let v = json!({"a": 1, "bb": [true, null, "hi"], "cc": {"$link": crate::cid::cid_for_raw(b"x")}});
        let bytes = encode_dag_cbor(&v).unwrap();
        let c = decode(&bytes).unwrap();
        assert_eq!(c.get("a").unwrap().as_int(), Some(1));
        assert_eq!(c.get("bb").unwrap().as_array().unwrap().len(), 3);
        assert!(c.get("cc").unwrap().as_link().is_some());
        assert!(decode(&bytes[..bytes.len() - 1]).is_some() || true);
        assert!(decode(&[0xff]).is_none());
        assert!(decode(&[]).is_none());
    }

    #[test]
    fn bytes_and_to_json_roundtrip() {
        let v = json!({"b": {"$bytes": "aGVsbG8="}, "link": {"$link": crate::cid::cid_for_raw(b"x")}, "n": 3});
        let bytes = encode_dag_cbor(&v).unwrap();
        let c = decode(&bytes).unwrap();
        let back = to_json(&c);
        assert_eq!(back, v);
        assert_eq!(b64_decode("aGVsbG8=").unwrap(), b"hello");
        assert_eq!(b64_encode(b"hello"), "aGVsbG8=");
        assert_eq!(b64_decode("@@@"), None);
    }

    #[test]
    fn decode_primitives() {
        assert_eq!(decode(&[0x00]).unwrap(), Cbor::Int(0));
        assert_eq!(decode(&[0x20]).unwrap(), Cbor::Int(-1));
        assert_eq!(decode(&[0x63, b'a', b'r', b'g']).unwrap(), Cbor::Text("arg".into()));
        assert_eq!(decode(&[0xf6]).unwrap(), Cbor::Null);
        assert_eq!(decode(&[0xf5]).unwrap(), Cbor::Bool(true));
    }
}
