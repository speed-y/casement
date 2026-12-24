//! Picks a dark base and a lively accent from wallpaper pixels (RGBA bytes).
//! Buckets colours on a 4-bit grid, then weights each bucket by how common and how saturated it is.

use serde::Serialize;
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Palette {
    pub base: String,
    pub accent: String,
    pub text: String,
}

impl Default for Palette {
    fn default() -> Self {
        Palette { base: "#16181d".into(), accent: "#7aa2ff".into(), text: "#f4f5f7".into() }
    }
}

fn hsl(r: f64, g: f64, b: f64) -> (f64, f64, f64) {
    let (r, g, b) = (r / 255.0, g / 255.0, b / 255.0);
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let l = (max + min) / 2.0;
    if max == min { return (0.0, 0.0, l); }
    let d = max - min;
    let s = if l > 0.5 { d / (2.0 - max - min) } else { d / (max + min) };
    let h = if max == r { (g - b) / d + if g < b { 6.0 } else { 0.0 } } else if max == g { (b - r) / d + 2.0 } else { (r - g) / d + 4.0 };
    (h * 60.0, s, l)
}

fn hex(h: f64, s: f64, l: f64) -> String {
    let a = s * l.min(1.0 - l);
    let f = |n: f64| {
        let k = (n + h / 30.0) % 12.0;
        let v = l - a * (-1.0f64).max((k - 3.0).min((9.0 - k).min(1.0)));
        (v * 255.0).round().clamp(0.0, 255.0) as u8
    };
    format!("#{:02x}{:02x}{:02x}", f(0.0), f(8.0), f(4.0))
}

pub fn extract(rgba: &[u8]) -> Palette {
    let mut buckets: HashMap<u32, (u32, u64, u64, u64)> = HashMap::new();
    for px in rgba.chunks_exact(4) {
        if px[3] < 128 { continue; }
        let key = ((px[0] as u32 >> 4) << 8) | ((px[1] as u32 >> 4) << 4) | (px[2] as u32 >> 4);
        let e = buckets.entry(key).or_insert((0, 0, 0, 0));
        e.0 += 1;
        e.1 += px[0] as u64;
        e.2 += px[1] as u64;
        e.3 += px[2] as u64;
    }
    if buckets.is_empty() { return Palette::default(); }
    let (mut dom, mut dom_score) = ((0.0, 0.0, 0.0), -1.0);
    let (mut acc, mut acc_score): (Option<(f64, f64, f64)>, f64) = (None, -1.0);
    for (n, r, g, b) in buckets.values() {
        let n = *n as f64;
        let c = hsl(*r as f64 / n, *g as f64 / n, *b as f64 / n);
        let d = n * (0.35 + c.1);
        if d > dom_score { dom_score = d; dom = c; }
        let a = n * c.1 * c.1 * (1.0 - (c.2 - 0.55).abs() * 1.6);
        if c.1 > 0.25 && c.2 > 0.25 && c.2 < 0.85 && a > acc_score { acc_score = a; acc = Some(c); }
    }
    let base = hex(dom.0, dom.1.min(0.45) * 0.8, 0.09);
    let accent = match acc {
        Some(a) => hex(a.0, a.1.max(0.55), a.2.clamp(0.58, 0.72)),
        None => hex(dom.0, dom.1.max(0.5), 0.65),
    };
    Palette { base, accent, text: "#f6f4f0".into() }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rgb(h: &str) -> (u8, u8, u8) {
        let p = |i: usize| u8::from_str_radix(&h[i..i + 2], 16).unwrap();
        (p(1), p(3), p(5))
    }

    #[test]
    fn dark_base_follows_the_common_colour_and_accent_the_saturated_one() {
        // 90% dull navy, 10% bright orange.
        let mut px = Vec::new();
        for i in 0..100 { px.extend_from_slice(if i < 90 { &[30, 40, 80, 255] } else { &[240, 130, 20, 255] }); }
        let p = extract(&px);
        let (r, g, b) = rgb(&p.base);
        assert!(b > r && (r as u32 + g as u32 + b as u32) < 120, "base {} should be dark blue", p.base);
        let (r, _, b) = rgb(&p.accent);
        assert!(r > 200 && b < 100, "accent {} should be orange", p.accent);
    }
}
