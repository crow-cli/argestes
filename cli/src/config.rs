//! Credential resolution: flags > environment > ~/.agents/argestes/.env.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default)]
pub struct Config {
    pub pds: Option<String>,
    pub handle: Option<String>,
    pub did: Option<String>,
    pub password: Option<String>,
    pub env_file: PathBuf,
}

pub fn env_file_path(flag: Option<&str>) -> PathBuf {
    if let Some(f) = flag {
        if !f.is_empty() {
            return PathBuf::from(f);
        }
    }
    if let Ok(f) = std::env::var("ARGESTES_ENV") {
        if !f.is_empty() {
            return PathBuf::from(f);
        }
    }
    PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".agents/argestes/.env")
}

pub fn read_env_file(path: &Path) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let Ok(text) = std::fs::read_to_string(path) else {
        return map;
    };
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let k = k.trim();
        let mut v = v.trim().to_string();
        let quoted = (v.starts_with('"') && v.ends_with('"') && v.len() >= 2)
            || (v.starts_with('\'') && v.ends_with('\'') && v.len() >= 2);
        if quoted {
            v = v[1..v.len() - 1].to_string();
        }
        if !k.is_empty() {
            map.insert(k.to_string(), v);
        }
    }
    map
}

/// Merge new credentials into the env file, keeping unrelated keys, chmod 600.
pub fn write_env_file(
    path: &Path,
    pds: &str,
    handle: &str,
    did: &str,
    password: &str,
) -> std::io::Result<()> {
    let mut map = read_env_file(path);
    map.insert("ATPROTO_PDS".into(), pds.trim_end_matches('/').to_string());
    map.insert("ATPROTO_HANDLE".into(), handle.to_string());
    map.insert("ATPROTO_DID".into(), did.to_string());
    map.insert("ATPROTO_PASSWORD".into(), password.to_string());
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }
    let mut out = String::new();
    for (k, v) in &map {
        out.push_str(&format!("{k}={v}\n"));
    }
    std::fs::write(path, out)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

pub fn load(env_file_flag: Option<&str>, pds_flag: Option<&str>, handle_flag: Option<&str>) -> Config {
    let path = env_file_path(env_file_flag);
    let file = read_env_file(&path);
    let pick = |flag: Option<&str>, env: &str, key: &str| -> Option<String> {
        if let Some(f) = flag {
            if !f.is_empty() {
                return Some(f.to_string());
            }
        }
        match std::env::var(env) {
            Ok(v) if !v.is_empty() => return Some(v),
            _ => {}
        }
        file.get(key).cloned().filter(|v| !v.is_empty())
    };
    Config {
        pds: pick(pds_flag, "ATPROTO_PDS", "ATPROTO_PDS")
            .map(|s| s.trim_end_matches('/').to_string()),
        handle: pick(handle_flag, "ATPROTO_HANDLE", "ATPROTO_HANDLE"),
        did: match std::env::var("ATPROTO_DID") {
            Ok(v) if !v.is_empty() => Some(v),
            _ => file.get("ATPROTO_DID").cloned().filter(|v| !v.is_empty()),
        },
        password: match std::env::var("ATPROTO_PASSWORD") {
            Ok(v) if !v.is_empty() => Some(v),
            _ => file.get("ATPROTO_PASSWORD").cloned().filter(|v| !v.is_empty()),
        },
        env_file: path,
    }
}
