//! Keys for widgets and sign-in tokens, kept in one file encrypted for this Windows user (DPAPI).

use crate::native::util::{protect, unprotect};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;

static STORE: Mutex<Option<(PathBuf, BTreeMap<String, String>)>> = Mutex::new(None);

pub fn init(dir: PathBuf) {
    let path = dir.join("secrets.bin");
    let map = std::fs::read(&path)
        .ok()
        .and_then(|b| unprotect(&b))
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    *STORE.lock().unwrap() = Some((path, map));
}

pub fn get(name: &str) -> Option<String> {
    STORE.lock().unwrap().as_ref()?.1.get(name).cloned()
}

pub fn set(name: &str, value: Option<&str>) {
    let mut guard = STORE.lock().unwrap();
    let Some((path, map)) = guard.as_mut() else { return };
    match value {
        Some(v) if !v.is_empty() => { map.insert(name.to_string(), v.to_string()); }
        _ => { map.remove(name); }
    }
    if let Some(bytes) = serde_json::to_vec(map).ok().and_then(|b| protect(&b)) {
        let _ = std::fs::write(path, bytes);
    }
}

/// The names of saved secrets, never their values, so settings can show what is set.
pub fn names() -> Vec<String> {
    STORE.lock().unwrap().as_ref().map(|(_, m)| m.keys().filter(|k| !k.starts_with("oauth:")).cloned().collect()).unwrap_or_default()
}
