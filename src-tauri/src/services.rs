//! Everything Casement fetches from the internet: the forecast, lyrics, calendar addresses, and the
//! read-only requests widgets make. Requests go out from here rather than the pages, so widgets are not
//! limited by browser rules, and keys stay out of the pages.

use casement_core::{ics, lrc};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::Duration;

/// HTTPS goes through Windows' own TLS (SChannel), so it follows the system's certificates and proxy rules.
pub fn agent() -> ureq::Agent {
    let mut b = ureq::AgentBuilder::new().timeout(Duration::from_secs(15)).user_agent("Casement/0.2 (open source Windows bar)");
    if let Ok(tls) = native_tls::TlsConnector::new() {
        b = b.tls_connector(std::sync::Arc::new(tls));
    }
    b.build()
}

fn get_json(url: &str) -> Option<Value> {
    agent().get(url).call().ok()?.into_json().ok()
}

fn enc(s: &str) -> String {
    form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

/// Forecast and air quality from Open-Meteo, which needs no key. The town is looked up by name.
pub fn weather(city: &str, fahrenheit: bool) -> Option<Value> {
    let city = city.trim();
    if city.is_empty() { return None; }
    let geo = get_json(&format!("https://geocoding-api.open-meteo.com/v1/search?count=1&name={}", enc(city)))?;
    let place = geo["results"].get(0)?;
    let (lat, lon) = (place["latitude"].as_f64()?, place["longitude"].as_f64()?);
    let unit = if fahrenheit { "&temperature_unit=fahrenheit&wind_speed_unit=mph" } else { "" };
    let f = get_json(&format!(
        "https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}&timezone=auto&forecast_days=6{unit}\
         &current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m,pressure_msl,visibility,uv_index,precipitation,is_day\
         &hourly=temperature_2m,weather_code,precipitation_probability&forecast_hours=24\
         &daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max,precipitation_probability_max,daylight_duration"
    ))?;
    let air = get_json(&format!(
        "https://air-quality-api.open-meteo.com/v1/air-quality?latitude={lat}&longitude={lon}&current=european_aqi,us_aqi,pm2_5,pm10,birch_pollen,grass_pollen,ragweed_pollen"
    ));
    let r = |v: &Value| v.as_f64().map(|x| x.round()).unwrap_or(0.0);
    let d = &f["daily"];
    let daily: Vec<Value> = d["time"].as_array()?.iter().enumerate().map(|(i, t)| json!({
        "date": t, "code": d["weather_code"][i], "high": r(&d["temperature_2m_max"][i]), "low": r(&d["temperature_2m_min"][i]),
    })).collect();
    let h = &f["hourly"];
    let hourly: Vec<Value> = h["time"].as_array().map(|a| a.iter().enumerate().map(|(i, t)| json!({
        "time": t, "temp": r(&h["temperature_2m"][i]), "code": h["weather_code"][i], "rain": h["precipitation_probability"][i],
    })).collect()).unwrap_or_default();
    let c = &f["current"];
    Some(json!({
        "place": place["name"], "lat": lat, "lon": lon,
        "temperature": r(&c["temperature_2m"]), "code": c["weather_code"],
        "high": r(&d["temperature_2m_max"][0]), "low": r(&d["temperature_2m_min"][0]),
        "daily": daily, "hourly": hourly,
        "feelsLike": r(&c["apparent_temperature"]), "humidity": c["relative_humidity_2m"], "wind": r(&c["wind_speed_10m"]),
        "windDirection": c["wind_direction_10m"], "pressure": r(&c["pressure_msl"]), "visibility": c["visibility"], "uv": c["uv_index"],
        "isDay": c["is_day"], "sunrise": d["sunrise"][0], "sunset": d["sunset"][0], "daylight": d["daylight_duration"][0],
        "rainChance": d["precipitation_probability_max"][0], "uvMax": d["uv_index_max"][0],
        "air": air.map(|a| a["current"].clone()).unwrap_or(Value::Null),
    }))
}

/// Synced lyrics from LRCLIB, a free community database. Empty when a song has none.
pub fn lyrics(artist: &str, title: &str, album: &str, duration: f64) -> Vec<lrc::LyricLine> {
    let exact = format!("https://lrclib.net/api/get?artist_name={}&track_name={}&album_name={}&duration={}", enc(artist), enc(title), enc(album), duration.round());
    if let Some(s) = get_json(&exact).and_then(|v| v["syncedLyrics"].as_str().map(String::from)) {
        return lrc::parse_lrc(&s);
    }
    let search = format!("https://lrclib.net/api/search?track_name={}&artist_name={}", enc(title), enc(artist));
    get_json(&search)
        .and_then(|v| v.as_array()?.iter().find_map(|x| x["syncedLyrics"].as_str().map(String::from)))
        .map(|s| lrc::parse_lrc(&s))
        .unwrap_or_default()
}

/// Reads each calendar's iCal address. Google and Outlook both offer a private one in their settings.
pub fn ics_calendars(urls: &[String]) -> Vec<ics::CalEvent> {
    let now = chrono::Utc::now().timestamp_millis();
    let (from, to) = (now - 86_400_000, now + 21 * 86_400_000);
    urls.iter()
        .filter(|u| !u.trim().is_empty())
        .filter_map(|u| {
            let url = u.trim().replacen("webcal:", "https:", 1);
            let text = agent().get(&url).call().ok()?.into_string().ok()?;
            Some(ics::parse_ics(&text, u, from, to))
        })
        .flatten()
        .collect()
}

/// A GET request on a widget's behalf. "{secret:name}" in the address or a header is replaced with
/// the saved secret of that name, so keys never pass through the pages.
pub fn http_get(url: &str, headers: &HashMap<String, String>, secret: impl Fn(&str) -> Option<String>) -> Value {
    let fill = |s: &str| -> String {
        let mut out = s.to_string();
        while let Some(start) = out.find("{secret:") {
            let Some(end) = out[start..].find('}') else { break };
            let name = out[start + 8..start + end].to_string();
            out.replace_range(start..start + end + 1, &secret(&name).unwrap_or_default());
        }
        out
    };
    let mut req = agent().get(&fill(url));
    for (k, v) in headers { req = req.set(k, &fill(v)); }
    match req.call() {
        Ok(res) => {
            let status = res.status();
            let body = res.into_string().unwrap_or_default();
            json!({ "status": status, "body": body })
        }
        Err(ureq::Error::Status(status, res)) => json!({ "status": status, "body": res.into_string().unwrap_or_default() }),
        Err(e) => json!({ "status": 0, "body": e.to_string() }),
    }
}

/// How long a TCP connection to the host's HTTPS port takes, in milliseconds.
pub fn ping(host: &str) -> Option<f64> {
    use std::net::{TcpStream, ToSocketAddrs};
    let addr = format!("{host}:443").to_socket_addrs().ok()?.next()?;
    let start = std::time::Instant::now();
    TcpStream::connect_timeout(&addr, Duration::from_secs(3)).ok()?;
    Some((start.elapsed().as_secs_f64() * 1000.0).round())
}
