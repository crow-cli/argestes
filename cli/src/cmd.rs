//! The argestes subcommands.

use crate::config::Config;
use crate::paper::{self, AtUri, Entry, COLLECTION};
use crate::xrpc::{self, Xrpc};
use anyhow::{anyhow, bail, Context, Result};
use clap::Args;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::io::IsTerminal;
use std::path::{Path, PathBuf};

fn require_target(cfg: &Config) -> Result<String> {
    cfg.handle
        .clone()
        .or_else(|| cfg.did.clone())
        .ok_or_else(|| {
            anyhow!(
                "no account: pass --handle <handle|did>, or write ~/.agents/argestes/.env (see `argestes login --help`)"
            )
        })
}

fn resolve_did(cfg: &Config, target: &str) -> Result<String> {
    xrpc::resolve_handle(cfg.pds.as_deref(), target)
}

fn pds_for(cfg: &Config, did: &str) -> Result<String> {
    match &cfg.pds {
        Some(p) => Ok(p.clone()),
        None => xrpc::pds_from_did_doc(did),
    }
}

fn own_did_and_pds(cfg: &Config) -> Result<(String, String)> {
    let target = require_target(cfg)?;
    let did = resolve_did(cfg, &target)?;
    let pds = pds_for(cfg, &did)?;
    Ok((did, pds))
}

fn list_papers(x: &Xrpc, repo: &str) -> Result<Vec<Entry>> {
    let mut out = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let mut q: Vec<(&str, String)> = vec![
            ("repo", repo.to_string()),
            ("collection", COLLECTION.to_string()),
            ("limit", "100".to_string()),
        ];
        if let Some(c) = &cursor {
            q.push(("cursor", c.clone()));
        }
        let v = x.get_json("com.atproto.repo.listRecords", &q)?;
        if let Some(records) = v["records"].as_array() {
            for r in records {
                out.push(Entry {
                    uri: r["uri"].as_str().unwrap_or("").to_string(),
                    cid: r["cid"].as_str().unwrap_or("").to_string(),
                    value: r["value"].clone(),
                });
            }
        }
        let next = v
            .get("cursor")
            .and_then(|c| c.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        match next {
            Some(c) if Some(&c) != cursor.as_ref() => cursor = Some(c),
            _ => break,
        }
    }
    Ok(out)
}

fn list_repos(x: &Xrpc) -> Result<Vec<Value>> {
    let mut out = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let mut q: Vec<(&str, String)> = vec![("limit", "100".to_string())];
        if let Some(c) = &cursor {
            q.push(("cursor", c.clone()));
        }
        let v = x.get_json("com.atproto.sync.listRepos", &q)?;
        let mut n = 0usize;
        if let Some(repos) = v["repos"].as_array() {
            n = repos.len();
            for r in repos {
                out.push(r.clone());
            }
        }
        if n == 0 {
            break;
        }
        let next = v
            .get("cursor")
            .and_then(|c| c.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        match next {
            Some(c) if Some(&c) != cursor.as_ref() => cursor = Some(c),
            _ => break,
        }
    }
    Ok(out)
}

// --- whoami ----------------------------------------------------------------

pub fn whoami(cfg: &Config, json_out: bool) -> Result<()> {
    let (did, pds) = own_did_and_pds(cfg)?;
    let x = Xrpc::new(&pds)?;
    let repo = x.get_json("com.atproto.repo.describeRepo", &[("repo", did.clone())])?;
    let handle = repo["handle"].as_str().unwrap_or("").to_string();
    let papers = list_papers(&x, &did)?;
    let auth: String = match &cfg.password {
        Some(pw) => {
            let ident = if handle.is_empty() { did.clone() } else { handle.clone() };
            match xrpc::create_session(&x, &ident, pw) {
                Ok(_) => "ok".to_string(),
                Err(e) => format!("failed: {e}"),
            }
        }
        None => "none".to_string(),
    };
    if json_out {
        println!(
            "{}",
            serde_json::to_string_pretty(&json!({
                "handle": handle,
                "did": did,
                "pds": pds,
                "auth": auth,
                "papers": papers.len(),
                "collection": COLLECTION,
                "repo": format!("https://argestes.science/#/repo/{did}"),
            }))?
        );
        return Ok(());
    }
    println!("handle    @{handle}");
    println!("did       {did}");
    println!("pds       {pds}");
    match auth.as_str() {
        "ok" => println!("auth      ok — writes enabled"),
        "none" => println!(
            "auth      none — reads only (run `argestes login` or add ATPROTO_PASSWORD to {})",
            cfg.env_file.display()
        ),
        other => println!("auth      {other}"),
    }
    println!("papers    {} in {COLLECTION}", papers.len());
    println!("repo      https://argestes.science/#/repo/{did}");
    Ok(())
}

// --- login -----------------------------------------------------------------

#[derive(Args, Debug)]
pub struct LoginArgs {
    /// read the password from stdin instead of prompting
    #[arg(long)]
    pub password_stdin: bool,
}

pub fn login(cfg: &Config, a: &LoginArgs, json_out: bool) -> Result<()> {
    let handle = cfg
        .handle
        .clone()
        .ok_or_else(|| anyhow!("pass --handle <handle|did>"))?;
    let pds = cfg.pds.clone().ok_or_else(|| {
        anyhow!("pass --pds <url> (e.g. https://pds.argestes.science or https://bsky.social)")
    })?;
    let pw = if a.password_stdin || !std::io::stdin().is_terminal() {
        let mut s = String::new();
        std::io::stdin().read_line(&mut s)?;
        s.trim_end_matches(['\r', '\n']).to_string()
    } else {
        rpassword::prompt_password(format!("password for {handle}: "))?
    };
    if pw.is_empty() {
        bail!("empty password");
    }
    let x = Xrpc::new(&pds)?;
    let s = xrpc::create_session(&x, &handle, &pw).with_context(|| format!("createSession on {pds}"))?;
    let did = s["did"].as_str().ok_or_else(|| anyhow!("createSession: no did"))?.to_string();
    let h = s["handle"].as_str().unwrap_or(&handle).to_string();
    crate::config::write_env_file(&cfg.env_file, &pds, &h, &did, &pw)?;
    if json_out {
        println!(
            "{}",
            serde_json::to_string_pretty(&json!({
                "pds": pds, "handle": h, "did": did, "env_file": cfg.env_file.display().to_string()
            }))?
        );
    } else {
        println!("signed in as @{h} ({did})");
        println!("saved       {} (mode 600)", cfg.env_file.display());
    }
    Ok(())
}

// --- repos -----------------------------------------------------------------

pub fn repos(cfg: &Config, json_out: bool) -> Result<()> {
    let pds = match &cfg.pds {
        Some(p) => p.clone(),
        None => own_did_and_pds(cfg)?.1,
    };
    let x = Xrpc::new(&pds)?;
    let repos = list_repos(&x)?;
    if json_out {
        println!("{}", serde_json::to_string_pretty(&json!(repos))?);
        return Ok(());
    }
    if repos.is_empty() {
        println!("no repos on {pds}");
        return Ok(());
    }
    for r in &repos {
        println!(
            "{}\t{} rev {}",
            r["did"].as_str().unwrap_or(""),
            r["active"].as_bool().map(|b| if b { "active" } else { "inactive" }).unwrap_or("?"),
            r["rev"].as_str().unwrap_or(""),
        );
    }
    Ok(())
}

// --- papers ----------------------------------------------------------------

#[derive(Args, Debug)]
#[command(after_help = "examples:\n  argestes papers\n  argestes papers --pds https://pds.argestes.science\n  argestes papers alice.test --pds http://localhost:2583")]
pub struct PapersArgs {
    /// repo: handle or DID (default: your own account)
    pub repo: Option<String>,
}

pub fn papers(cfg: &Config, a: &PapersArgs, json_out: bool) -> Result<()> {
    let (did, pds) = match &a.repo {
        Some(r) => {
            let did = resolve_did(cfg, r)?;
            let pds = pds_for(cfg, &did)?;
            (did, pds)
        }
        None => own_did_and_pds(cfg)?,
    };
    let x = Xrpc::new(&pds)?;
    let mut list = list_papers(&x, &did)?;
    // newest first
    list.sort_by(|a, b| b.created_at().cmp(&a.created_at()));
    if json_out {
        let out: Vec<Value> = list
            .iter()
            .map(|p| {
                json!({
                    "uri": p.uri, "cid": p.cid, "rkey": p.rkey(), "title": p.title(),
                    "authors": p.authors(), "categories": p.categories(), "createdAt": p.created_at(),
                })
            })
            .collect();
        println!("{}", serde_json::to_string_pretty(&out)?);
        return Ok(());
    }
    if list.is_empty() {
        println!("no papers in {did} (on {pds})");
        return Ok(());
    }
    for p in &list {
        let authors = p.authors().join(", ");
        let cats = p.categories().join(", ");
        println!("{}", p.uri);
        println!(
            "    {} — {}{}",
            p.title(),
            if authors.is_empty() { "anonymous".into() } else { authors },
            if cats.is_empty() { String::new() } else { format!("  [{cats}]") }
        );
    }
    Ok(())
}

// --- read ------------------------------------------------------------------

#[derive(Args, Debug)]
#[command(after_help = "example:\n  argestes read at://did:plc:.../net.bisks.protoxiv.paper/3n5...\n\n--json prints {uri, cid, verified, value}: the raw record plus the CID check.")]
pub struct ReadArgs {
    /// at:// URI of the record
    pub uri: String,
}

pub fn read(cfg: &Config, a: &ReadArgs, json_out: bool) -> Result<()> {
    let at = AtUri::parse(&a.uri)?;
    let did = resolve_did(cfg, &at.authority)?;
    let pds = pds_for(cfg, &did)?;
    let x = Xrpc::new(&pds)?;
    let v = x.get_json(
        "com.atproto.repo.getRecord",
        &[
            ("repo", did.clone()),
            ("collection", at.collection.clone()),
            ("rkey", at.rkey.clone()),
        ],
    )?;
    let uri = v["uri"].as_str().unwrap_or(&a.uri).to_string();
    let cid = v["cid"].as_str().unwrap_or("").to_string();
    let value = v["value"].clone();
    let verified = argestes_core::verify_record_cid(&value.to_string(), &cid);
    if json_out {
        println!(
            "{}",
            serde_json::to_string_pretty(&json!({
                "uri": uri, "cid": cid, "verified": verified, "value": value
            }))?
        );
        return Ok(());
    }
    let e = Entry { uri: uri.clone(), cid: cid.clone(), value };
    println!("title      {}", e.title());
    println!("authors    {}", e.authors().join(", "));
    println!("categories {}", e.categories().join(", "));
    println!("createdAt  {}", e.created_at());
    println!("uri        {uri}");
    println!(
        "cid        {cid}  ({})",
        if verified { "verified ✓" } else { "MISMATCH ✗" }
    );
    println!("view       https://argestes.science/#/paper/{did}/{}", at.rkey);
    if let Some(assets) = e.assets() {
        for (path, a) in assets {
            if let Some(c) = a["ref"]["$link"].as_str() {
                println!(
                    "asset      {path}  {}  {} B",
                    a["mimeType"].as_str().unwrap_or("?"),
                    a["size"].as_u64().map(|n| n.to_string()).unwrap_or("?".into())
                );
                let _ = c;
            } else if let Some(url) = a["url"].as_str() {
                println!("asset      {path}  url {url}");
            }
        }
    }
    println!("\n--- abstract ---\n{}", e.abstract_text());
    println!("\n--- typst ---\n{}", e.typst());
    Ok(())
}

// --- search ----------------------------------------------------------------

#[derive(Args, Debug)]
#[command(after_help = "examples:\n  argestes search \"merkle proof\"\n  argestes search wind --repo argestes.science\n  argestes search shard --all --pds https://pds.argestes.science\n\nthe index is a local BM25 over the paper records of the chosen repos\n(the same engine the browser compiles to wasm). no server.")]
pub struct SearchArgs {
    /// query text
    pub query: String,
    /// repo (handle or DID) to search; repeatable
    #[arg(long = "repo", value_name = "REPO")]
    pub repos: Vec<String>,
    /// search every repo on a PDS (needs --pds)
    #[arg(long)]
    pub all: bool,
    /// max hits
    #[arg(long, default_value_t = 10)]
    pub limit: usize,
}

pub fn search(cfg: &Config, a: &SearchArgs, json_out: bool) -> Result<()> {
    let mut targets: Vec<(String, String)> = Vec::new(); // (did, pds)
    if a.all {
        let pds = cfg
            .pds
            .clone()
            .ok_or_else(|| anyhow!("--all searches the repos on a PDS: pass --pds <url>"))?;
        let x = Xrpc::new(&pds)?;
        for r in list_repos(&x)? {
            if let Some(did) = r["did"].as_str() {
                targets.push((did.to_string(), pds.clone()));
            }
        }
    } else if !a.repos.is_empty() {
        for r in &a.repos {
            let did = resolve_did(cfg, r)?;
            let pds = pds_for(cfg, &did)?;
            targets.push((did, pds));
        }
    } else {
        targets.push(own_did_and_pds(cfg)?);
    }
    let mut ix = argestes_core::SearchIndex::new();
    let mut by_key: HashMap<(String, String), Entry> = HashMap::new();
    let mut npapers = 0usize;
    for (did, pds) in &targets {
        let x = Xrpc::new(pds)?;
        for p in list_papers(&x, did)? {
            let rkey = p.rkey();
            ix.add_doc(did, &rkey, &p.title(), &p.index_body());
            by_key.insert((did.clone(), rkey), p);
            npapers += 1;
        }
    }
    let raw = ix.search(&a.query, a.limit as u32);
    let hits: Vec<Value> = serde_json::from_str(&raw).unwrap_or_default();
    if json_out {
        let out: Vec<Value> = hits
            .iter()
            .map(|h| {
                let did = h["did"].as_str().unwrap_or("");
                let rkey = h["rkey"].as_str().unwrap_or("");
                let e = by_key.get(&(did.to_string(), rkey.to_string()));
                json!({
                    "score": h["score"],
                    "uri": format!("at://{did}/{COLLECTION}/{rkey}"),
                    "title": h["title"],
                    "authors": e.map(|e| e.authors()).unwrap_or_default(),
                })
            })
            .collect();
        println!("{}", serde_json::to_string_pretty(&out)?);
        return Ok(());
    }
    if hits.is_empty() {
        println!(
            "no hits for {:?} ({} {} across {} repo(s))",
            a.query,
            npapers,
            if npapers == 1 { "paper" } else { "papers" },
            targets.len()
        );
        return Ok(());
    }
    for (i, h) in hits.iter().enumerate() {
        let did = h["did"].as_str().unwrap_or("");
        let rkey = h["rkey"].as_str().unwrap_or("");
        let score = h["score"].as_f64().unwrap_or(0.0);
        let title = h["title"].as_str().unwrap_or("");
        let authors = by_key
            .get(&(did.to_string(), rkey.to_string()))
            .map(|e| e.authors().join(", "))
            .unwrap_or_default();
        println!("{:>2}. {:.3}  {}", i + 1, score, title);
        println!("    {}", if authors.is_empty() { "anonymous".to_string() } else { authors });
        println!("    at://{did}/{COLLECTION}/{rkey}");
    }
    Ok(())
}

// --- verify ----------------------------------------------------------------

#[derive(Args, Debug)]
#[command(after_help = "re-hashes the record (canonical DAG-CBOR -> sha-256 -> CID) and downloads + re-hashes every asset blob. exits 1 if anything fails.")]
pub struct VerifyArgs {
    /// at:// URI of the record
    pub uri: String,
}

pub fn verify(cfg: &Config, a: &VerifyArgs, json_out: bool) -> Result<()> {
    let at = AtUri::parse(&a.uri)?;
    let did = resolve_did(cfg, &at.authority)?;
    let pds = pds_for(cfg, &did)?;
    let x = Xrpc::new(&pds)?;
    let v = x.get_json(
        "com.atproto.repo.getRecord",
        &[
            ("repo", did.clone()),
            ("collection", at.collection.clone()),
            ("rkey", at.rkey.clone()),
        ],
    )?;
    let uri = v["uri"].as_str().unwrap_or(&a.uri).to_string();
    let cid = v["cid"].as_str().unwrap_or("").to_string();
    let value = v["value"].clone();
    let record_ok = argestes_core::verify_record_cid(&value.to_string(), &cid);
    let mut ok_all = record_ok;
    let mut assets: Vec<Value> = Vec::new();
    if let Some(map) = value["assets"].as_object() {
        for (path, a) in map {
            if let Some(bcid) = a["ref"]["$link"].as_str() {
                let entry = match x.get_bytes(
                    "com.atproto.sync.getBlob",
                    &[("did", did.clone()), ("cid", bcid.to_string())],
                ) {
                    Ok(bytes) => {
                        let cid_ok = argestes_core::verify_raw_cid(&bytes, bcid);
                        let size_ok = a["size"].as_u64().map(|s| s == bytes.len() as u64).unwrap_or(true);
                        let ok = cid_ok && size_ok;
                        if !ok {
                            ok_all = false;
                        }
                        json!({"path": path, "cid": bcid, "bytes": bytes.len(), "ok": ok, "cid_ok": cid_ok, "size_ok": size_ok})
                    }
                    Err(e) => {
                        ok_all = false;
                        json!({"path": path, "cid": bcid, "ok": false, "error": e.to_string()})
                    }
                };
                assets.push(entry);
            } else if let Some(url) = a["url"].as_str() {
                assets.push(json!({"path": path, "url": url, "ok": true, "skipped": "external url"}));
            }
        }
    }
    if json_out {
        println!(
            "{}",
            serde_json::to_string_pretty(&json!({
                "uri": uri, "cid": cid, "record_ok": record_ok, "assets": assets, "ok": ok_all
            }))?
        );
    } else {
        println!(
            "record  {cid}  {}",
            if record_ok { "ok ✓" } else { "MISMATCH ✗" }
        );
        for ar in &assets {
            let path = ar["path"].as_str().unwrap_or("");
            if let Some(s) = ar["skipped"].as_str() {
                println!("asset   {path}  ok (skipped: {s})");
            } else if ar["ok"].as_bool() == Some(true) {
                println!(
                    "asset   {path}  {}  {} B  ok ✓",
                    ar["cid"].as_str().unwrap_or(""),
                    ar["bytes"].as_u64().unwrap_or(0)
                );
            } else {
                println!(
                    "asset   {path}  FAIL: {}",
                    ar["error"].as_str().unwrap_or("cid or size mismatch")
                );
            }
        }
        println!("{}", if ok_all { "verified ✓" } else { "FAILED ✗" });
    }
    if !ok_all {
        std::process::exit(1);
    }
    Ok(())
}

// --- publish ---------------------------------------------------------------

#[derive(Args, Debug)]
#[command(after_help = "examples:\n  argestes publish ./mypaper --title \"Hop Search over Merkle Repos\" \\\n      --authors \"Thomas Wood\" --categories cs.DC,cs.IR --abstract \"One paragraph.\"\n\nthe directory must contain main.typ (the root Typst source). every other file\nbecomes an asset blob in the record's assets map (figures, csv/json, included\n.typ chapters), under the same relative path. re-publish with --rkey to replace.\n\nauth comes from --handle/--pds + ATPROTO_PASSWORD or ~/.agents/argestes/.env.")]
pub struct PublishArgs {
    /// manuscript directory containing main.typ
    pub dir: PathBuf,
    /// paper title
    #[arg(long)]
    pub title: String,
    /// semicolon-separated authors, e.g. "Alice Example; Bob Example"
    #[arg(long)]
    pub authors: String,
    /// comma-separated categories, e.g. cs.DC,cs.IR
    #[arg(long, default_value = "")]
    pub categories: String,
    /// abstract text
    #[arg(long = "abstract", default_value = "")]
    pub abstract_: String,
    /// read the abstract from a file
    #[arg(long = "abstract-file", value_name = "FILE")]
    pub abstract_file: Option<PathBuf>,
    /// replace an existing record with this rkey
    #[arg(long)]
    pub rkey: Option<String>,
}

fn collect_assets(dir: &Path) -> Result<Vec<(String, PathBuf)>> {
    fn walk(root: &Path, cur: &Path, out: &mut Vec<(String, PathBuf)>) -> Result<()> {
        let mut entries: Vec<_> = std::fs::read_dir(cur)?.collect::<std::io::Result<Vec<_>>>()?;
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let p = e.path();
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || name == "__pycache__" {
                continue;
            }
            if p.is_dir() {
                walk(root, &p, out)?;
            } else if p.is_file() {
                let rel = p.strip_prefix(root)?.to_string_lossy().replace('\\', "/");
                if rel == "main.typ" {
                    continue;
                }
                out.push((rel, p));
            }
        }
        Ok(())
    }
    let mut out = Vec::new();
    walk(dir, dir, &mut out)?;
    Ok(out)
}

fn collect_typ_files(dir: &Path) -> Vec<String> {
    std::fs::read_dir(dir)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .filter(|e| e.path().extension().map(|x| x == "typ").unwrap_or(false))
                .map(|e| e.file_name().to_string_lossy().to_string())
                .collect()
        })
        .unwrap_or_default()
}

pub fn publish(cfg: &Config, a: &PublishArgs, json_out: bool) -> Result<()> {
    let dir = &a.dir;
    if !dir.is_dir() {
        bail!("not a directory: {}", dir.display());
    }
    let main_typ = dir.join("main.typ");
    if !main_typ.is_file() {
        let found = collect_typ_files(dir);
        bail!(
            "argestes accepts only Typst manuscripts: put the root source at {}{}",
            main_typ.display(),
            if found.is_empty() {
                String::new()
            } else {
                format!(" (found: {})", found.join(", "))
            }
        );
    }
    let authors: Vec<String> = a
        .authors
        .split(';')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if authors.is_empty() {
        bail!("--authors is required (semicolon-separated)");
    }
    let categories: Vec<String> = a
        .categories
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let abstract_text = match &a.abstract_file {
        Some(f) => std::fs::read_to_string(f)
            .with_context(|| format!("read {}", f.display()))?
            .trim()
            .to_string(),
        None => a.abstract_.trim().to_string(),
    };
    let typst_src = std::fs::read_to_string(&main_typ)
        .with_context(|| format!("read {}", main_typ.display()))?;

    let target = require_target(cfg)?;
    let pw = cfg.password.clone().ok_or_else(|| {
        anyhow!(
            "no password: put ATPROTO_PASSWORD in {} or the environment (see `argestes login --help`)",
            cfg.env_file.display()
        )
    })?;
    let did_pre = resolve_did(cfg, &target)?;
    let pds = pds_for(cfg, &did_pre)?;
    let x = Xrpc::new(&pds)?;
    let sess = xrpc::create_session(&x, &target, &pw).with_context(|| format!("createSession on {pds}"))?;
    let did = sess["did"].as_str().unwrap_or(&did_pre).to_string();
    let jwt = sess["accessJwt"].as_str().ok_or_else(|| anyhow!("createSession: no accessJwt"))?.to_string();
    let x = x.with_auth(jwt);

    let srv = x.get_json("com.atproto.server.describeServer", &[])?;
    let limit = srv["blobUploadLimit"].as_u64().unwrap_or(5 * 1024 * 1024);

    let assets = collect_assets(dir)?;
    let mut asset_map = Map::new();
    let mut total = 0u64;
    for (rel, path) in &assets {
        let bytes = std::fs::read(path).with_context(|| format!("read {rel}"))?;
        if bytes.len() as u64 > limit {
            bail!(
                "asset {rel} is {} bytes, over the PDS blob limit of {limit} bytes",
                bytes.len()
            );
        }
        let mime = if path.extension().map(|e| e == "typ").unwrap_or(false) {
            "text/vnd.typst"
        } else {
            mime_guess::from_path(path).first_raw().unwrap_or("application/octet-stream")
        };
        let blob = x.upload_blob(mime, &bytes).with_context(|| format!("uploadBlob {rel}"))?;
        asset_map.insert(rel.clone(), blob);
        total += bytes.len() as u64;
    }
    let mut rec = json!({
        "$type": COLLECTION,
        "title": a.title,
        "authors": authors,
        "abstract": abstract_text,
        "categories": categories,
        "typst": typst_src,
        "createdAt": paper::now_iso8601(),
    });
    if !asset_map.is_empty() {
        rec["assets"] = Value::Object(asset_map);
    }
    let resp = if let Some(rkey) = &a.rkey {
        x.post_json(
            "com.atproto.repo.putRecord",
            &json!({"repo": did, "collection": COLLECTION, "rkey": rkey, "record": rec}),
        )?
    } else {
        x.post_json(
            "com.atproto.repo.createRecord",
            &json!({"repo": did, "collection": COLLECTION, "record": rec}),
        )?
    };
    let uri = resp["uri"].as_str().unwrap_or("").to_string();
    let cid = resp["cid"].as_str().unwrap_or("").to_string();
    let rkey = uri.rsplit('/').next().unwrap_or("").to_string();
    if json_out {
        println!(
            "{}",
            serde_json::to_string_pretty(&json!({
                "uri": uri, "cid": cid, "did": did, "rkey": rkey,
                "assets": assets.len(), "asset_bytes": total
            }))?
        );
    } else {
        println!("published {uri}");
        println!("  cid      {cid}");
        println!("  assets   {} blob(s), {total} B", assets.len());
        println!("  view     https://argestes.science/#/paper/{did}/{rkey}");
    }
    Ok(())
}
