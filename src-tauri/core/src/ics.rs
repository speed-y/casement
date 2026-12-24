//! Reads the subset of iCalendar that Google and Outlook calendar addresses use: VEVENTs with
//! DTSTART/DTEND, RRULEs with FREQ=DAILY|WEEKLY|MONTHLY|YEARLY, INTERVAL, COUNT, UNTIL and weekly BYDAY,
//! and EXDATE. Repeats are worked out in the event's own time zone, so they keep their wall-clock time across DST.

use chrono::{Datelike, Duration, Local, Months, NaiveDate, NaiveDateTime, TimeZone, Utc};
use chrono_tz::Tz;
use serde::Serialize;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CalEvent {
    pub id: String,
    pub title: String,
    pub start: i64,
    pub end: i64,
    pub all_day: bool,
    pub source: String,
}

#[derive(Clone, Copy)]
enum Zone {
    Utc,
    Local,
    Named(Tz),
}

impl Zone {
    fn to_ms(self, t: NaiveDateTime) -> i64 {
        match self {
            Zone::Utc => Utc.from_utc_datetime(&t).timestamp_millis(),
            Zone::Local => Local.from_local_datetime(&t).earliest().map(|d| d.timestamp_millis()).unwrap_or(0),
            Zone::Named(tz) => tz.from_local_datetime(&t).earliest().map(|d| d.timestamp_millis()).unwrap_or(0),
        }
    }
}

struct When {
    at: NaiveDateTime,
    zone: Zone,
    all_day: bool,
}

fn parse_when(value: &str, params: &str) -> Option<When> {
    let v = value.trim();
    let zone_param = params.split(';').find_map(|p| p.strip_prefix("TZID="));
    if v.len() == 8 {
        let d = NaiveDate::parse_from_str(v, "%Y%m%d").ok()?;
        return Some(When { at: d.and_hms_opt(0, 0, 0)?, zone: Zone::Local, all_day: true });
    }
    let (body, utc) = match v.strip_suffix('Z') {
        Some(b) => (b, true),
        None => (v, false),
    };
    let at = NaiveDateTime::parse_from_str(body, "%Y%m%dT%H%M%S").ok()?;
    let zone = if utc {
        Zone::Utc
    } else {
        zone_param.and_then(|z| z.trim_matches('"').parse::<Tz>().ok()).map(Zone::Named).unwrap_or(Zone::Local)
    };
    Some(When { at, zone, all_day: false })
}

fn unescape(s: &str) -> String {
    s.replace("\\,", ",").replace("\\;", ";").replace("\\n", " ").replace("\\N", " ").replace("\\\\", "\\")
}

#[derive(Default)]
struct Raw {
    uid: String,
    summary: String,
    start: Option<When>,
    end: Option<When>,
    rrule: Option<HashMap<String, String>>,
    exdates: HashSet<i64>,
}

pub fn parse_ics(text: &str, source: &str, from: i64, to: i64) -> Vec<CalEvent> {
    let unfolded = text.replace("\r\n", "\n").replace("\n ", "").replace("\n\t", "");
    let mut raws: Vec<Raw> = Vec::new();
    let mut cur: Option<Raw> = None;
    for line in unfolded.lines() {
        match line {
            "BEGIN:VEVENT" => { cur = Some(Raw::default()); continue; }
            "END:VEVENT" => { if let Some(r) = cur.take() { if r.start.is_some() { raws.push(r); } } continue; }
            _ => {}
        }
        let Some(r) = cur.as_mut() else { continue };
        let Some((head, value)) = line.split_once(':') else { continue };
        let (name, params) = head.split_once(';').unwrap_or((head, ""));
        match name {
            "UID" => r.uid = value.to_string(),
            "SUMMARY" => r.summary = unescape(value),
            "DTSTART" => r.start = parse_when(value, params),
            "DTEND" => r.end = parse_when(value, params),
            "RRULE" => r.rrule = Some(value.split(';').filter_map(|kv| kv.split_once('=')).map(|(k, v)| (k.to_string(), v.to_string())).collect()),
            "EXDATE" => {
                for v in value.split(',') {
                    if let Some(w) = parse_when(v, params) { r.exdates.insert(w.zone.to_ms(w.at)); }
                }
            }
            _ => {}
        }
    }

    let mut out = Vec::new();
    for r in raws {
        let start = r.start.unwrap();
        let first_ms = start.zone.to_ms(start.at);
        let length = match &r.end {
            Some(e) => e.zone.to_ms(e.at) - first_ms,
            None => if start.all_day { 86_400_000 } else { 3_600_000 },
        };
        let title = if r.summary.is_empty() { "Untitled".to_string() } else { r.summary.clone() };
        let mut push = |ms: i64| {
            if r.exdates.contains(&ms) || ms + length < from || ms > to { return; }
            out.push(CalEvent { id: format!("{}@{}", r.uid, ms), title: title.clone(), start: ms, end: ms + length, all_day: start.all_day, source: source.to_string() });
        };
        let Some(rule) = &r.rrule else { push(first_ms); continue };
        let interval = rule.get("INTERVAL").and_then(|v| v.parse::<i64>().ok()).unwrap_or(1).max(1);
        let count = rule.get("COUNT").and_then(|v| v.parse::<usize>().ok()).unwrap_or(usize::MAX);
        let until = rule.get("UNTIL").and_then(|u| parse_when(u, "")).map(|w| w.zone.to_ms(w.at)).unwrap_or(i64::MAX);
        let days = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
        let mut by_day: Vec<i64> = rule.get("BYDAY").map(|b| b.split(',').filter_map(|d| days.iter().position(|x| d.ends_with(x)).map(|i| i as i64)).collect()).unwrap_or_default();
        by_day.sort();
        let freq = rule.get("FREQ").map(String::as_str).unwrap_or("");
        let mut n = 0usize;
        'steps: for step in 0..5000i64 {
            let base = match freq {
                "DAILY" => start.at + Duration::days(step * interval),
                "WEEKLY" => start.at + Duration::days(step * interval * 7),
                "MONTHLY" => match start.at.checked_add_months(Months::new((step * interval) as u32)) { Some(b) => b, None => break },
                "YEARLY" => match start.at.checked_add_months(Months::new((step * interval * 12) as u32)) { Some(b) => b, None => break },
                _ => break,
            };
            let candidates: Vec<NaiveDateTime> = if freq == "WEEKLY" && !by_day.is_empty() {
                let week_start = base - Duration::days(base.weekday().num_days_from_sunday() as i64);
                by_day.iter().map(|d| week_start + Duration::days(*d)).filter(|c| *c >= start.at).collect()
            } else {
                vec![base]
            };
            for c in candidates {
                let ms = start.zone.to_ms(c);
                if ms > until || n >= count { break 'steps; }
                n += 1;
                push(ms);
            }
            if start.zone.to_ms(base) > to { break; }
        }
    }
    out.sort_by_key(|e| e.start);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn iso(ms: i64) -> String {
        Utc.timestamp_millis_opt(ms).unwrap().format("%Y-%m-%dT%H:%M").to_string()
    }

    #[test]
    fn weekly_byday_with_exdate_and_tzid() {
        let ics = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:standup\r\nSUMMARY:Standup\r\nDTSTART;TZID=America/New_York:20260105T093000\r\nDTEND;TZID=America/New_York:20260105T094500\r\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4\r\nEXDATE;TZID=America/New_York:20260107T093000\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:one\r\nSUMMARY:Dinner\\, with Sam\r\nDTSTART:20260106T183000Z\r\nEND:VEVENT\r\nEND:VCALENDAR";
        let from = Utc.with_ymd_and_hms(2026, 1, 1, 0, 0, 0).unwrap().timestamp_millis();
        let to = Utc.with_ymd_and_hms(2026, 2, 1, 0, 0, 0).unwrap().timestamp_millis();
        let events = parse_ics(ics, "t", from, to);
        let standups: Vec<String> = events.iter().filter(|e| e.title == "Standup").map(|e| iso(e.start)).collect();
        // 9:30 in New York in January is 14:30 UTC. Four occurrences counted, one removed by EXDATE.
        assert_eq!(standups, vec!["2026-01-05T14:30", "2026-01-12T14:30", "2026-01-14T14:30"]);
        let dinner = events.iter().find(|e| e.title == "Dinner, with Sam").unwrap();
        assert_eq!(dinner.end - dinner.start, 3_600_000);
    }

    #[test]
    fn daily_repeat_keeps_wall_clock_across_dst() {
        // Europe/Budapest moves clocks forward on 29 March 2026: 08:00 local is 07:00 UTC before, 06:00 UTC after.
        let ics = "BEGIN:VEVENT\nUID:a\nSUMMARY:Run\nDTSTART;TZID=Europe/Budapest:20260328T080000\nRRULE:FREQ=DAILY;COUNT=2\nEND:VEVENT";
        let events = parse_ics(ics, "t", 0, i64::MAX / 2);
        let times: Vec<String> = events.iter().map(|e| iso(e.start)).collect();
        assert_eq!(times, vec!["2026-03-28T07:00", "2026-03-29T06:00"]);
    }
}
