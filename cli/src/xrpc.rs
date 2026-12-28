//! Minimal com.atproto XRPC client: JSON requests, blob upload/download,
//! handle resolution and DID-document PDS discovery.

use anyhow::{anyhow, bail, Context, Result};
use reqwest::blocking::Client;
use serde_json::Value;
use std::time::Duration;

pub struct Xrpc {
    pub base: String,
    http: Client,
    auth: Option<String>,
}

fn ua() -> String {
    format!("argestes-cli/{}", env!("CARGO_PKG_VERSION"))
}

impl Xrpc {
    pub fn new(base: &str) -> Result<Xrpc> {
        let http = Client::builder()
            .user_agent(ua())
            .timeout(Duration::from_secs(300))
            .build()
            .context("build http client")?;
        Ok(Xrpc {
            base: base.trim_end_matches('/').to_string(),
            http,
            auth: None,
        })
    }

    pub fn with_auth(mut self, jwt: String) -> Xrpc {
        self.auth = Some(jwt);
        self
    }

    fn url(&self, method: &str, query: &[(&str, String)]) -> String {
        let mut u = format!("{}/xrpc/{}", self.base, method);
        if !query.is_empty() {
            let qs: Vec<String> = query
                .iter()
                .map(|(k, v)| format!("{}={}", k, urlencode(v)))
                .collect();
            u.push('?');
            u.push_str(&qs.join("&"));
        }
        u
    }

    fn auth_header(&self, rb: reqwest::blocking::RequestBuilder) -> reqwest::blocking::RequestBuilder {
        match &self.auth {
            Some(t) => rb.header("Authorization", format!("Bearer {t}")),
            None => rb,
        }
    }

    fn parse(resp: reqwest::blocking::Response, method: &str) -> Result<Value> {
        let status = resp.status();
        let text = resp.text().context("read response body")?;
        if !status.is_success() {
            if let Ok(v) = serde_json::from_str::<Value>(&text) {
                let err = v["error"].as_str().unwrap_or("");
                let msg = v["message"].as_str().unwrap_or("");
                bail!("{method}: HTTP {status}: {err} {msg}");
            }
            bail!("{method}: HTTP {status}: {}", text.chars().take(200).collect::<String>());
        }
        if text.trim().is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_str(&text).with_context(|| format!("{method}: invalid JSON response"))
    }

    pub fn get_json(&self, method: &str, query: &[(&str, String)]) -> Result<Value> {
        let url = self.url(method, query);
        let rb = self.auth_header(self.http.get(&url).header("Accept", "application/json"));
        let resp = rb.send().with_context(|| format!("GET {url}"))?;
        Self::parse(resp, method)
    }

    pub fn post_json(&self, method: &str, body: &Value) -> Result<Value> {
        let url = self.url(method, &[]);
        let rb = self.auth_header(self.http.post(&url).json(body));
        let resp = rb.send().with_context(|| format!("POST {url}"))?;
        Self::parse(resp, method)
    }

    pub fn upload_blob(&self, mime: &str, bytes: &[u8]) -> Result<Value> {
        let url = self.url("com.atproto.repo.uploadBlob", &[]);
        let rb = self
            .auth_header(self.http.post(&url).header("Content-Type", mime).body(bytes.to_vec()));
        let resp = rb.send().with_context(|| format!("POST {url}"))?;
        let v = Self::parse(resp, "uploadBlob")?;
        v.get("blob")
            .cloned()
            .ok_or_else(|| anyhow!("uploadBlob: response has no blob"))
    }

    pub fn get_bytes(&self, method: &str, query: &[(&str, String)]) -> Result<Vec<u8>> {
        let url = self.url(method, query);
        let rb = self.auth_header(self.http.get(&url));
        let resp = rb.send().with_context(|| format!("GET {url}"))?;
        let status = resp.status();
        if !status.is_success() {
            let text = resp.text().unwrap_or_default();
            bail!("{method}: HTTP {status}: {}", text.chars().take(200).collect::<String>());
        }
        Ok(resp.bytes().context("read body")?.to_vec())
    }
}

fn urlencode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

/// POST com.atproto.server.createSession; returns the session JSON.
pub fn create_session(x: &Xrpc, identifier: &str, password: &str) -> Result<Value> {
    let v = x.post_json(
        "com.atproto.server.createSession",
        &serde_json::json!({"identifier": identifier, "password": password}),
    )?;
    if v["accessJwt"].as_str().is_none() {
        bail!("createSession: response has no accessJwt");
    }
    Ok(v)
}

/// handle -> DID. Uses the PDS's resolveHandle first when a PDS is known,
/// then the public AppView. Passes DIDs through unchanged.
pub fn resolve_handle(pds: Option<&str>, handle: &str) -> Result<String> {
    if handle.starts_with("did:") {
        return Ok(handle.to_string());
    }
    let mut bases: Vec<String> = Vec::new();
    if let Some(p) = pds {
        bases.push(p.to_string());
    }
    bases.push("https://public.api.bsky.app".to_string());
    let mut last: Option<anyhow::Error> = None;
    for base in bases {
        let x = match Xrpc::new(&base) {
            Ok(x) => x,
            Err(e) => {
                last = Some(e);
                continue;
            }
        };
        match x.get_json("com.atproto.identity.resolveHandle", &[("handle", handle.to_string())]) {
            Ok(v) => {
                if let Some(did) = v["did"].as_str() {
                    return Ok(did.to_string());
                }
            }
            Err(e) => last = Some(e),
        }
    }
    Err(last.unwrap_or_else(|| anyhow!("could not resolve handle {handle}")))
}

/// DID document -> PDS base URL (#atproto_pds serviceEndpoint).
pub fn pds_from_did_doc(did: &str) -> Result<String> {
    let url = if did.starts_with("did:plc:") {
        format!("https://plc.directory/{did}")
    } else if let Some(rest) = did.strip_prefix("did:web:") {
        let host = rest.replace("%3A", ":").replace(':', "/");
        format!("https://{host}/.well-known/did.json")
    } else {
        bail!("unsupported DID method: {did}");
    };
    let http = Client::builder()
        .user_agent(ua())
        .timeout(Duration::from_secs(30))
        .build()
        .context("build http client")?;
    let doc: Value = http
        .get(&url)
        .send()
        .with_context(|| format!("GET {url}"))?
        .error_for_status()
        .with_context(|| format!("GET {url}"))?
        .json()
        .with_context(|| format!("{url}: invalid JSON"))?;
    if let Some(services) = doc["service"].as_array() {
        for s in services {
            if s["type"].as_str() == Some("AtprotoPersonalDataServer") {
                if let Some(ep) = s["serviceEndpoint"].as_str() {
                    return Ok(ep.trim_end_matches('/').to_string());
                }
            }
        }
    }
    bail!("DID document for {did} has no #atproto_pds service")
}
