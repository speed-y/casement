//! Parses LRC synced lyrics ("[01:23.45] words") into timed lines, in seconds.

use regex::Regex;
use serde::Serialize;
use std::sync::OnceLock;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct LyricLine {
    pub time: f64,
    pub text: String,
}

pub fn parse_lrc(lrc: &str) -> Vec<LyricLine> {
    static STAMP: OnceLock<Regex> = OnceLock::new();
    static TAG: OnceLock<Regex> = OnceLock::new();
    let stamp = STAMP.get_or_init(|| Regex::new(r"\[(\d+):(\d+(?:\.\d+)?)\]").unwrap());
    let tag = TAG.get_or_init(|| Regex::new(r"\[[^\]]*\]").unwrap());
    let mut out = Vec::new();
    for line in lrc.lines() {
        let text = tag.replace_all(line, "").trim().to_string();
        for c in stamp.captures_iter(line) {
            let m: f64 = c[1].parse().unwrap_or(0.0);
            let s: f64 = c[2].parse().unwrap_or(0.0);
            out.push(LyricLine { time: m * 60.0 + s, text: text.clone() });
        }
    }
    out.sort_by(|a, b| a.time.partial_cmp(&b.time).unwrap());
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_are_timed_and_sorted() {
        let l = parse_lrc("[00:05.50]Second\n[00:01.00]First\n[00:09.00]");
        assert_eq!(l.len(), 3);
        assert_eq!(l[0], LyricLine { time: 1.0, text: "First".into() });
        assert_eq!(l[1].time, 5.5);
        assert_eq!(l[2].text, "");
    }
}
