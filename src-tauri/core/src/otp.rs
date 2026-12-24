//! Finds a one-time sign-in code in a notification's text, such as "Your code is 482 913".
//! A code needs a hint word nearby (code, OTP, verification, sign in, PIN, ...), so order numbers,
//! prices, phone numbers and times are left alone.

use regex::Regex;
use std::sync::OnceLock;

const HINTS: &[&str] = &[
    "code", "kód", "kod", "código", "codice", "otp", "passcode", "password", "pin", "verif", "one-time", "one time",
    "2fa", "two-factor", "two factor", "log in", "login", "sign in", "sign-in", "signin", "security", "authenticat",
    "confirm", "token", "bestätigung", "megerősít", "azonosít",
];

#[derive(Debug, Clone, PartialEq)]
pub struct Code {
    /// The characters to type, without spaces or dashes.
    pub value: String,
}

pub fn find_code(text: &str) -> Option<Code> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"(?:\b[A-Z]-)?\b(\d{3}[ -]\d{3}|\d{4,8})\b").unwrap());
    let lower = text.to_lowercase();
    // A hint counts only at the start of a word, so "pin" does not match "shipping".
    let has_hint = HINTS.iter().any(|h| {
        lower.match_indices(h).any(|(i, _)| lower[..i].chars().next_back().map_or(true, |c| !c.is_alphanumeric()))
    });
    if !has_hint {
        return None;
    }
    let bytes = text.as_bytes();
    for m in re.captures_iter(text) {
        let whole = m.get(0).unwrap();
        let digits = m.get(1).unwrap();
        let before = text[..whole.start()].trim_end_matches(' ');
        let after = &text[whole.end()..];
        // Money, references and phone-style prefixes.
        if before.ends_with(['$', '€', '£', '#', '+', '¥']) { continue; }
        // Times and dates such as 14:30 or 2026-01-05, decimals such as 12.50, and percentages.
        let next = after.chars().next();
        let next2 = after.chars().nth(1);
        if matches!(next, Some('%')) { continue; }
        if matches!(next, Some(':' | '.' | ',' | '/' | '-')) && next2.is_some_and(|c| c.is_ascii_digit()) { continue; }
        let prev = whole.start().checked_sub(1).map(|i| bytes[i] as char);
        if matches!(prev, Some(':' | '.' | '/' | '-')) && whole.start() >= 2 && (bytes[whole.start() - 2] as char).is_ascii_digit() { continue; }
        if after.trim_start().to_lowercase().starts_with(['%']) { continue; }
        let value: String = digits.as_str().chars().filter(|c| c.is_ascii_digit()).collect();
        return Some(Code { value });
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(t: &str) -> Option<String> {
        find_code(t).map(|c| c.value)
    }

    #[test]
    fn finds_common_code_messages() {
        assert_eq!(code("Your verification code is 482913"), Some("482913".into()));
        assert_eq!(code("G-482913 is your Google verification code."), Some("482913".into()));
        assert_eq!(code("Use 123 456 to sign in to Contoso"), Some("123456".into()));
        assert_eq!(code("Your login code: 7731. It expires in 10 minutes."), Some("7731".into()));
        assert_eq!(code("Hívja a 06301234567 számot, kód: 5521"), Some("5521".into()));
    }

    #[test]
    fn leaves_other_numbers_alone() {
        assert_eq!(code("Your order 48291 has shipped"), None);
        assert_eq!(code("Your order 48291 is shipping today"), None);
        assert_eq!(code("Meeting moved to 14:30"), None);
        assert_eq!(code("You paid $1234 with code SAVE"), None);
        assert_eq!(code("Discount code: 2026-01-05 only, 1500% off"), None);
    }
}
