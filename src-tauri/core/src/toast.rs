//! Pulls the visible text lines out of a Windows toast notification's XML payload.

use regex::Regex;
use std::sync::OnceLock;

pub fn toast_texts(xml: &str) -> Vec<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"(?s)<text\b[^>]*>(.*?)</text>").unwrap());
    re.captures_iter(xml)
        .map(|c| unescape(c[1].trim()))
        .filter(|t| !t.is_empty())
        .collect()
}

fn unescape(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&#39;", "'").replace("&amp;", "&")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_text_elements_in_order() {
        let xml = r#"<toast><visual><binding template="ToastGeneric"><text hint-maxLines="1">Sam</text><text>Dinner at 7? &amp; bring wine</text><text placement="attribution"></text></binding></visual></toast>"#;
        assert_eq!(toast_texts(xml), vec!["Sam", "Dinner at 7? & bring wine"]);
    }
}
