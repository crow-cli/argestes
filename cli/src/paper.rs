//! Paper records: AT-URIs, the record accessors, the Typst text stripper used
//! for indexing, and an ISO-8601 timestamp without a date crate.

use anyhow::{anyhow, bail, Result};
use serde_json::Value;

pub const COLLECTION: &str = "net.bisks.protoxiv.paper";

pub struct AtUri {
    pub authority: String,
    pub collection: String,
    pub rkey: String,
}

impl AtUri {
    pub fn parse(s: &str) -> Result<AtUri> {
        let rest = s.strip_prefix("at://").ok_or_else(|| anyhow!("not an at:// URI: {s}"))?;
        let mut it = rest.splitn(3, '/');
        let authority = it.next().unwrap_or("");
        let collection = it.next().unwrap_or("");
        let rkey = it.next().unwrap_or("");
        if authority.is_empty() || collection.is_empty() || rkey.is_empty() {
            bail!("expected at://<did>/<collection>/<rkey>, got: {s}");
        }
        Ok(AtUri {
            authority: authority.to_string(),
            collection: collection.to_string(),
            rkey: rkey.to_string(),
        })
    }
}

/// One record as returned by listRecords / getRecord.
pub struct Entry {
    pub uri: String,
    pub cid: String,
    pub value: Value,
}

impl Entry {
    pub fn rkey(&self) -> String {
        self.uri.rsplit('/').next().unwrap_or("").to_string()
    }
    pub fn title(&self) -> String {
        self.value["title"].as_str().unwrap_or("(untitled)").to_string()
    }
    pub fn authors(&self) -> Vec<String> {
        strings(&self.value["authors"])
    }
    pub fn categories(&self) -> Vec<String> {
        strings(&self.value["categories"])
    }
    pub fn abstract_text(&self) -> String {
        self.value["abstract"].as_str().unwrap_or("").to_string()
    }
    pub fn typst(&self) -> String {
        self.value["typst"].as_str().unwrap_or("").to_string()
    }
    pub fn created_at(&self) -> String {
        self.value["createdAt"].as_str().unwrap_or("").to_string()
    }
    pub fn assets(&self) -> Option<&serde_json::Map<String, Value>> {
        self.value.get("assets").and_then(|a| a.as_object())
    }
    /// The text fed to the BM25 index — same recipe as the browser client.
    pub fn index_body(&self) -> String {
        format!("{} {}", self.abstract_text(), strip_typst(&self.typst()))
    }
}

fn strings(v: &Value) -> Vec<String> {
    v.as_array()
        .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default()
}

/// Mirror of the browser's stripTypst: drop // comments and \cmd / #cmd names.
pub fn strip_typst(src: &str) -> String {
    let mut out = String::with_capacity(src.len());
    let mut chars = src.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '/' && chars.peek() == Some(&'/') {
            chars.next();
            while let Some(&n) = chars.peek() {
                chars.next();
                if n == '\n' {
                    out.push('\n');
                    break;
                }
            }
            out.push(' ');
        } else if c == '\\' || c == '#' {
            out.push(' ');
            while let Some(&n) = chars.peek() {
                if n.is_ascii_alphabetic() {
                    chars.next();
                } else {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Current UTC time as an atproto datetime, e.g. 2026-12-28T21:10:00.000Z.
pub fn now_iso8601() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let (y, m, d) = civil_from_days(secs.div_euclid(86400));
    let sod = secs.rem_euclid(86400);
    let (hh, mm, ss) = (sod / 3600, (sod % 3600) / 60, sod % 60);
    format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}.000Z")
}

/// Days since the Unix epoch -> (year, month, day). Howard Hinnant's algorithm.
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as i64; // [0, 146096]
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365; // [0, 399]
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_at_uris() {
        let u = AtUri::parse("at://did:plc:abc/net.bisks.protoxiv.paper/3n5xyz").unwrap();
        assert_eq!(u.authority, "did:plc:abc");
        assert_eq!(u.collection, COLLECTION);
        assert_eq!(u.rkey, "3n5xyz");
        assert!(AtUri::parse("https://example.com/x").is_err());
        assert!(AtUri::parse("at://did:plc:abc/net.bisks.protoxiv.paper").is_err());
    }

    #[test]
    fn strips_typst_commands_and_comments() {
        let s = strip_typst("// hello\n#set text(size: 10pt)\n#image(\"fig.png\") the wind");
        assert!(s.contains("the wind"));
        assert!(!s.contains("hello"));
        assert!(!s.contains("set"));
        assert!(!s.contains("image"));
    }

    #[test]
    fn civil_dates() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(20815), (2026, 12, 28));
        assert_eq!(civil_from_days(19723), (2024, 1, 1));
    }
}
