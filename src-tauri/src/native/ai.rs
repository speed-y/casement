//! AI usage read from the logs that Claude Code and Codex keep on this PC, so the widgets need no key.

use serde_json::{json, Value};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

fn home() -> Option<PathBuf> { std::env::var_os("USERPROFILE").map(PathBuf::from) }

/// .jsonl files under a folder changed within `max_age`, newest first.
fn recent_logs(dir: &Path, max_age: Duration) -> Vec<PathBuf> {
    let mut out = vec![];
    let mut stack = vec![dir.to_path_buf()];
    let cutoff = SystemTime::now() - max_age;
    while let Some(d) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&d) else { continue };
        for e in entries.flatten() {
            let p = e.path();
            let Ok(meta) = e.metadata() else { continue };
            if meta.is_dir() { stack.push(p); continue; }
            let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
            if p.extension().is_some_and(|x| x == "jsonl") && modified >= cutoff { out.push((modified, p)); }
        }
    }
    out.sort_by(|a, b| b.0.cmp(&a.0));
    out.into_iter().map(|(_, p)| p).collect()
}

fn lines(path: &Path) -> impl Iterator<Item = Value> {
    let file = std::fs::File::open(path).ok();
    file.into_iter().flat_map(|f| BufReader::new(f).lines().map_while(Result::ok)).filter_map(|l| serde_json::from_str(&l).ok())
}

fn ms(ts: &str) -> Option<i64> { chrono::DateTime::parse_from_rfc3339(ts).ok().map(|t| t.timestamp_millis()) }

/// Claude Code: tokens in the current five-hour usage window (when it resets) and today, from
/// %USERPROFILE%\.claude\projects. Windows start on the hour of their first message, as Claude's do.
pub fn claude_code() -> Value {
    let Some(dir) = home().map(|h| h.join(r".claude\projects")) else { return Value::Null };
    if !dir.exists() { return Value::Null; }
    let mut seen = std::collections::HashSet::new();
    let mut entries: Vec<(i64, u64)> = vec![];
    for path in recent_logs(&dir, Duration::from_secs(36 * 3600)) {
        for v in lines(&path) {
            let usage = &v["message"]["usage"];
            if !usage.is_object() { continue; }
            let key = format!("{}:{}", v["message"]["id"].as_str().unwrap_or(""), v["requestId"].as_str().unwrap_or(""));
            if key != ":" && !seen.insert(key) { continue; }
            let Some(t) = v["timestamp"].as_str().and_then(ms) else { continue };
            let n = ["input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"].iter().map(|k| usage[*k].as_u64().unwrap_or(0)).sum();
            entries.push((t, n));
        }
    }
    entries.sort();
    let now = chrono::Local::now();
    let today = now.date_naive().and_hms_opt(0, 0, 0).and_then(|d| d.and_local_timezone(chrono::Local).single()).map(|d| d.timestamp_millis()).unwrap_or(0);
    let window = 5 * 3600 * 1000;
    let (mut start, mut block) = (None::<i64>, 0u64);
    for &(t, n) in &entries {
        if start.is_none_or(|s| t >= s + window) { start = Some(t - t % 3_600_000); block = 0; }
        block += n;
    }
    let now_ms = now.timestamp_millis();
    let active = start.is_some_and(|s| now_ms < s + window);
    json!({
        "today": entries.iter().filter(|e| e.0 >= today).map(|e| e.1).sum::<u64>(),
        "block": if active { block } else { 0 },
        "resetsAt": if active { json!(start.unwrap() + window) } else { Value::Null },
    })
}

/// Codex: how much of the ChatGPT plan's limits is used, as Codex itself last logged it in
/// %USERPROFILE%\.codex\sessions (the five-hour window and the weekly one).
pub fn codex() -> Value {
    let Some(dir) = home().map(|h| h.join(r".codex\sessions")) else { return Value::Null };
    for path in recent_logs(&dir, Duration::from_secs(400 * 86400)).into_iter().take(5) {
        let Ok(modified) = std::fs::metadata(&path).and_then(|m| m.modified()) else { continue };
        let at = modified.duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
        let last = lines(&path).filter(|v| v["payload"]["rate_limits"].is_object()).last();
        if let Some(v) = last {
            let r = &v["payload"]["rate_limits"];
            let limit = |l: &Value| {
                if !l.is_object() { return Value::Null; }
                let resets = l["resets_at"].as_i64().map(|s| s * 1000)
                    .or_else(|| l["resets_in_seconds"].as_i64().map(|s| v["timestamp"].as_str().and_then(ms).unwrap_or(at) + s * 1000));
                json!({ "percent": l["used_percent"], "minutes": l["window_minutes"], "resetsAt": resets })
            };
            return json!({ "primary": limit(&r["primary"]), "secondary": limit(&r["secondary"]), "at": at });
        }
    }
    Value::Null
}
