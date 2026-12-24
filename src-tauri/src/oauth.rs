//! Signing in to Google Calendar and Outlook with the standard desktop flow (OAuth 2 with PKCE and a
//! one-time local redirect). Only read access to calendars is requested. The refresh token is kept in
//! the encrypted secrets file; nothing goes anywhere but Google or Microsoft.
//!
//! Each provider needs a client ID from an app registration: set them in settings, or at build time
//! with the CASEMENT_GOOGLE_CLIENT_ID, CASEMENT_GOOGLE_CLIENT_SECRET and CASEMENT_MICROSOFT_CLIENT_ID
//! environment variables. A desktop client's "secret" is not confidential; Google still requires it.

use crate::secrets;
use crate::services::agent;
use base64::Engine;
use casement_core::ics::CalEvent;
use rand::Rng;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Clone, Copy, PartialEq)]
pub enum Provider {
    Google,
    Microsoft,
}

impl Provider {
    pub fn parse(s: &str) -> Option<Self> {
        match s { "google" => Some(Self::Google), "microsoft" => Some(Self::Microsoft), _ => None }
    }
    fn key(self) -> &'static str {
        match self { Self::Google => "google", Self::Microsoft => "microsoft" }
    }
    fn auth_url(self) -> &'static str {
        match self { Self::Google => "https://accounts.google.com/o/oauth2/v2/auth", Self::Microsoft => "https://login.microsoftonline.com/common/oauth2/v2.0/authorize" }
    }
    fn token_url(self) -> &'static str {
        match self { Self::Google => "https://oauth2.googleapis.com/token", Self::Microsoft => "https://login.microsoftonline.com/common/oauth2/v2.0/token" }
    }
    fn scope(self) -> &'static str {
        match self { Self::Google => "https://www.googleapis.com/auth/calendar.readonly", Self::Microsoft => "offline_access Calendars.Read" }
    }
}

pub struct Clients {
    pub google_id: String,
    pub google_secret: String,
    pub microsoft_id: String,
}

impl Clients {
    fn id(&self, p: Provider) -> &str {
        match p { Provider::Google => &self.google_id, Provider::Microsoft => &self.microsoft_id }
    }
}

pub fn build_clients(settings: &Value) -> Clients {
    let pick = |key: &str, env: Option<&str>| settings[key].as_str().filter(|s| !s.is_empty()).map(String::from).or(env.map(String::from)).unwrap_or_default();
    Clients {
        google_id: pick("googleClientId", option_env!("CASEMENT_GOOGLE_CLIENT_ID")),
        google_secret: pick("googleClientSecret", option_env!("CASEMENT_GOOGLE_CLIENT_SECRET")),
        microsoft_id: pick("microsoftClientId", option_env!("CASEMENT_MICROSOFT_CLIENT_ID")),
    }
}

pub fn connected(p: Provider) -> bool {
    secrets::get(&format!("oauth:{}", p.key())).is_some()
}

pub fn disconnect(p: Provider) {
    secrets::set(&format!("oauth:{}", p.key()), None);
    if let Some(t) = TOKENS.lock().unwrap().as_mut() { t.remove(p.key()); }
}

fn b64url(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn enc(s: &str) -> String {
    form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

/// Opens the provider's sign-in page in the browser and waits up to five minutes for the redirect.
pub fn connect(p: Provider, clients: &Clients) -> Result<(), String> {
    let client_id = clients.id(p);
    if client_id.is_empty() {
        return Err("Add a client ID for this provider in settings first.".into());
    }
    let verifier = b64url(&rand::thread_rng().gen::<[u8; 32]>());
    let challenge = b64url(&Sha256::digest(verifier.as_bytes()));
    let state = b64url(&rand::thread_rng().gen::<[u8; 16]>());
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let redirect = match p { Provider::Google => format!("http://127.0.0.1:{port}"), Provider::Microsoft => format!("http://localhost:{port}") };
    let url = format!(
        "{}?client_id={}&redirect_uri={}&response_type=code&scope={}&code_challenge={}&code_challenge_method=S256&state={}&access_type=offline&prompt=consent",
        p.auth_url(), enc(client_id), enc(&redirect), enc(p.scope()), challenge, state
    );
    crate::native::util::open(&url);

    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let deadline = Instant::now() + Duration::from_secs(300);
    let code = loop {
        if Instant::now() > deadline { return Err("Sign-in timed out.".into()); }
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_nonblocking(false);
                let mut buf = [0u8; 8192];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let query = req.split_whitespace().nth(1).and_then(|path| path.split_once('?')).map(|(_, q)| q).unwrap_or("");
                let params: HashMap<String, String> = form_urlencoded::parse(query.as_bytes()).into_owned().collect();
                let ok = params.get("state") == Some(&state) && params.contains_key("code");
                let body = if ok { "Casement is connected. You can close this tab." } else { "Sign-in did not finish. You can close this tab and try again." };
                let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\n\r\n<!doctype html><body style=\"font:16px system-ui;padding:40px\">{body}</body>");
                if ok { break params["code"].clone(); }
                if params.contains_key("error") { return Err("Sign-in was cancelled.".into()); }
            }
            Err(_) => std::thread::sleep(Duration::from_millis(200)),
        }
    };

    let mut form = vec![("client_id", client_id.to_string()), ("code", code), ("code_verifier", verifier), ("grant_type", "authorization_code".into()), ("redirect_uri", redirect)];
    if p == Provider::Google { form.push(("client_secret", clients.google_secret.clone())); }
    let token = post_form(p.token_url(), &form)?;
    let refresh = token["refresh_token"].as_str().ok_or("The provider did not return a refresh token.")?;
    secrets::set(&format!("oauth:{}", p.key()), Some(refresh));
    remember(p, &token);
    Ok(())
}

fn post_form(url: &str, form: &[(&str, String)]) -> Result<Value, String> {
    let pairs: Vec<(&str, &str)> = form.iter().map(|(k, v)| (*k, v.as_str())).collect();
    match agent().post(url).send_form(&pairs) {
        Ok(r) => r.into_json().map_err(|e| e.to_string()),
        Err(ureq::Error::Status(_, r)) => Err(r.into_string().unwrap_or_default()),
        Err(e) => Err(e.to_string()),
    }
}

static TOKENS: Mutex<Option<HashMap<&'static str, (String, Instant)>>> = Mutex::new(None);

fn remember(p: Provider, token: &Value) {
    if let Some(access) = token["access_token"].as_str() {
        let life = token["expires_in"].as_u64().unwrap_or(3600).saturating_sub(120);
        TOKENS.lock().unwrap().get_or_insert_with(HashMap::new).insert(p.key(), (access.to_string(), Instant::now() + Duration::from_secs(life)));
    }
}

fn access_token(p: Provider, clients: &Clients) -> Option<String> {
    if let Some((t, until)) = TOKENS.lock().unwrap().get_or_insert_with(HashMap::new).get(p.key()) {
        if Instant::now() < *until { return Some(t.clone()); }
    }
    let refresh = secrets::get(&format!("oauth:{}", p.key()))?;
    let mut form = vec![("client_id", clients.id(p).to_string()), ("refresh_token", refresh), ("grant_type", "refresh_token".into())];
    if p == Provider::Google { form.push(("client_secret", clients.google_secret.clone())); }
    let token = post_form(p.token_url(), &form).ok()?;
    if let Some(r) = token["refresh_token"].as_str() { secrets::set(&format!("oauth:{}", p.key()), Some(r)); }
    remember(p, &token);
    token["access_token"].as_str().map(String::from)
}

fn get(url: &str, token: &str, extra: Option<(&str, &str)>) -> Option<Value> {
    let mut req = agent().get(url).set("Authorization", &format!("Bearer {token}"));
    if let Some((k, v)) = extra { req = req.set(k, v); }
    req.call().ok()?.into_json().ok()
}

fn ms(s: &str) -> Option<i64> {
    if let Ok(d) = chrono::DateTime::parse_from_rfc3339(s) { return Some(d.timestamp_millis()); }
    if let Ok(d) = chrono::NaiveDateTime::parse_from_str(s.split('.').next().unwrap_or(s), "%Y-%m-%dT%H:%M:%S") { return Some(d.and_utc().timestamp_millis()); }
    let d = chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()?;
    use chrono::TimeZone;
    chrono::Local.from_local_datetime(&d.and_hms_opt(0, 0, 0)?).earliest().map(|x| x.timestamp_millis())
}

/// Events from the next three weeks, from every calendar the account shows.
pub fn events(p: Provider, clients: &Clients) -> Vec<CalEvent> {
    let Some(token) = access_token(p, clients) else { return vec![] };
    let now = chrono::Utc::now();
    let (from, to) = ((now - chrono::Duration::days(1)).to_rfc3339(), (now + chrono::Duration::days(21)).to_rfc3339());
    let mut out = Vec::new();
    match p {
        Provider::Google => {
            let list = get("https://www.googleapis.com/calendar/v3/users/me/calendarList?minAccessRole=reader", &token, None);
            let ids: Vec<String> = list
                .and_then(|l| l["items"].as_array().cloned())
                .unwrap_or_default()
                .iter()
                .filter(|c| c["selected"].as_bool().unwrap_or(c["primary"].as_bool().unwrap_or(false)))
                .filter_map(|c| c["id"].as_str().map(String::from))
                .collect();
            for id in ids {
                let url = format!("https://www.googleapis.com/calendar/v3/calendars/{}/events?singleEvents=true&orderBy=startTime&maxResults=250&timeMin={}&timeMax={}", enc(&id), enc(&from), enc(&to));
                for e in get(&url, &token, None).and_then(|v| v["items"].as_array().cloned()).unwrap_or_default() {
                    if e["status"] == "cancelled" { continue; }
                    let all_day = e["start"]["date"].is_string();
                    let (Some(s), Some(en)) = (e["start"]["dateTime"].as_str().or(e["start"]["date"].as_str()).and_then(ms), e["end"]["dateTime"].as_str().or(e["end"]["date"].as_str()).and_then(ms)) else { continue };
                    out.push(CalEvent { id: format!("g:{}", e["id"].as_str().unwrap_or("")), title: e["summary"].as_str().unwrap_or("Busy").to_string(), start: s, end: en, all_day, source: "google".into() });
                }
            }
        }
        Provider::Microsoft => {
            let url = format!("https://graph.microsoft.com/v1.0/me/calendarView?startDateTime={}&endDateTime={}&$top=250&$select=id,subject,start,end,isAllDay,isCancelled", enc(&from), enc(&to));
            for e in get(&url, &token, Some(("Prefer", "outlook.timezone=\"UTC\""))).and_then(|v| v["value"].as_array().cloned()).unwrap_or_default() {
                if e["isCancelled"].as_bool() == Some(true) { continue; }
                let (Some(s), Some(en)) = (e["start"]["dateTime"].as_str().and_then(ms), e["end"]["dateTime"].as_str().and_then(ms)) else { continue };
                out.push(CalEvent { id: format!("m:{}", e["id"].as_str().unwrap_or("")), title: e["subject"].as_str().unwrap_or("Busy").to_string(), start: s, end: en, all_day: e["isAllDay"].as_bool().unwrap_or(false), source: "microsoft".into() });
            }
        }
    }
    out
}
