#![windows_subsystem = "windows"]
//! Casement: a bar, a launcher and a window switcher for Windows 11.
//!
//! One process. Background threads watch Windows (windows, media, system, wallpaper, notifications)
//! and the internet (weather, calendars, lyrics), and keep one state that is pushed to the four pages:
//! the bar, the launcher, the switcher and settings. The pages call back through the `call` command.

mod chat;
mod native;
mod oauth;
mod secrets;
mod services;

use casement_core::palette;
use native::host::{self, HostEvent};
use native::{ai, desktop, extra, media, quick, shell, system, util};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_autostart::ManagerExt;
use windows::Win32::Foundation::HWND;

const BAR_HEIGHT: f64 = 36.0;
/// Room below the bar for the panel: most of the screen's height, up to 900 logical px.
fn panel_room(screen_height: f64) -> f64 { (screen_height - BAR_HEIGHT - 60.0).clamp(300.0, 900.0) }

const DEFAULT_SETTINGS: &str = r#"{
  "position": "top", "hideTaskbar": true, "launchAtLogin": false, "city": "", "units": "celsius", "clock24h": true,
  "worldClock": { "label": "Tokyo", "timeZone": "Asia/Tokyo" }, "calendars": [], "lyrics": true,
  "notificationsInPill": true, "codesInPill": true,
  "left": ["system", "memory", "clock", "weather"], "right": ["apps", "quick", "battery", "worldclock"],
  "widgets": {}, "googleClientId": "", "googleClientSecret": "", "microsoftClientId": "",
  "chat": { "provider": "claude-cli", "models": {} }
}"#;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct AppState {
    settings: Value,
    windows: Vec<shell::WindowInfo>,
    media: Value,
    lyrics: Value,
    system: Value,
    battery: Value,
    volume: Value,
    /// Facts and switches for the library widgets (see native/extra.rs).
    extra: Value,
    /// Quick-settings radios: wifi and bluetooth, each true, false or null (not on this PC).
    quick: Value,
    weather: Value,
    events: Vec<Value>,
    todos: Value,
    timer: Value,
    stash: Value,
    palette: palette::Palette,
    toast: Value,
    code: Value,
    notice: Value,
    /// The latest notifications, newest first, for the panel.
    notices: Vec<Value>,
    accounts: Value,
    secrets: Vec<String>,
}

static APP: OnceLock<AppHandle> = OnceLock::new();
static STATE: OnceLock<Mutex<AppState>> = OnceLock::new();
static SAVED: OnceLock<Mutex<Value>> = OnceLock::new();
static DIRTY: AtomicBool = AtomicBool::new(false);
static REMOTE_EVENTS: Mutex<Vec<Value>> = Mutex::new(Vec::new());
static HIT_RECTS: Mutex<Vec<[f64; 4]>> = Mutex::new(Vec::new());
static MEDIA: OnceLock<Mutex<Option<media::Watcher>>> = OnceLock::new();
static SWITCHER_OPEN: AtomicBool = AtomicBool::new(false);
static BAR_HIDDEN: AtomicBool = AtomicBool::new(false);
static WALLPAPER: Mutex<Option<String>> = Mutex::new(None);

fn app() -> &'static AppHandle {
    APP.get().unwrap()
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn with_state<R>(f: impl FnOnce(&mut AppState) -> R) -> R {
    let r = f(&mut STATE.get().unwrap().lock().unwrap());
    DIRTY.store(true, Ordering::SeqCst);
    r
}

fn read_state<R>(f: impl FnOnce(&AppState) -> R) -> R {
    f(&STATE.get().unwrap().lock().unwrap())
}

fn setting(key: &str) -> Value {
    read_state(|s| s.settings[key].clone())
}

// ---------- Saved data ----------

fn data_dir() -> PathBuf {
    let dir = app().path().app_data_dir().unwrap_or_else(|_| PathBuf::from("."));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn load_saved() -> Value {
    let path = data_dir().join("casement.json");
    let bytes = std::fs::read(&path).ok();
    // Editors such as Notepad and PowerShell may save with a byte order mark.
    let parsed = bytes.as_deref().and_then(|b| serde_json::from_slice::<Value>(b.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(b)).ok());
    // A file that cannot be read is kept aside rather than overwritten with the defaults.
    if bytes.is_some() && parsed.is_none() { let _ = std::fs::rename(&path, data_dir().join("casement.unreadable.json")); }
    let mut saved = parsed.unwrap_or(json!({}));
    let mut settings: Value = serde_json::from_str(DEFAULT_SETTINGS).unwrap();
    if let (Some(dst), Some(src)) = (settings.as_object_mut(), saved["settings"].as_object()) {
        for (k, v) in src { dst.insert(k.clone(), v.clone()); }
    }
    saved["settings"] = settings;
    for key in ["todos", "localEvents", "stash"] {
        if !saved[key].is_array() { saved[key] = json!([]); }
    }
    saved
}

fn persist() {
    let (settings, todos, stash) = read_state(|s| (s.settings.clone(), s.todos.clone(), s.stash.clone()));
    let mut saved = SAVED.get().unwrap().lock().unwrap();
    saved["settings"] = settings;
    saved["todos"] = todos;
    saved["stash"] = stash;
    let _ = std::fs::write(data_dir().join("casement.json"), serde_json::to_vec_pretty(&*saved).unwrap_or_default());
}

fn refresh_events() {
    let cutoff = now_ms() - 86_400_000;
    let local: Vec<Value> = SAVED.get().unwrap().lock().unwrap()["localEvents"].as_array().cloned().unwrap_or_default().into_iter().filter(|e| e["end"].as_i64().unwrap_or(0) > cutoff).collect();
    let mut all = local;
    all.extend(REMOTE_EVENTS.lock().unwrap().iter().cloned());
    all.sort_by_key(|e| e["start"].as_i64().unwrap_or(0));
    with_state(|s| s.events = all);
}

fn toast(text: &str) {
    with_state(|s| s.toast = json!({ "text": text, "at": now_ms() }));
}

// ---------- Windows of our own ----------

fn win(label: &str) -> Option<WebviewWindow> {
    app().get_webview_window(label)
}

fn hwnd(w: &WebviewWindow) -> HWND {
    HWND(w.hwnd().map(|h| h.0 as *mut _).unwrap_or(std::ptr::null_mut()))
}

fn page(label: &str, file: &str) -> WebviewWindowBuilder<'static, tauri::Wry, AppHandle> {
    WebviewWindowBuilder::new(app(), label, WebviewUrl::App(format!("renderer/{file}").into()))
}

/// Where the bar window belongs: the full width of the primary screen, at its top or bottom edge,
/// inside the strip it reserves rather than in the work area below it.
fn bar_rect() -> Option<(PhysicalPosition<i32>, PhysicalSize<u32>, f64)> {
    let mon = win("bar")?.primary_monitor().ok()??;
    let scale = mon.scale_factor();
    let (pos, size) = (mon.position(), mon.size());
    let h = ((BAR_HEIGHT + panel_room(size.height as f64 / scale)) * scale).round() as u32;
    let y = if setting("position") == "bottom" { pos.y + size.height as i32 - h as i32 } else { pos.y };
    Some((PhysicalPosition::new(pos.x, y), PhysicalSize::new(size.width, h), scale))
}

fn place_bar() {
    let (Some(bar), Some((pos, size, scale))) = (win("bar"), bar_rect()) else { return };
    // Reserve the strip first: Windows moves windows out of a newly reserved strip, so the bar
    // is placed after the reservation, and keep_bar_in_place corrects any later move.
    if !smoke() { host::set_appbar(setting("position") == "bottom", (BAR_HEIGHT * scale).round() as i32); }
    let _ = bar.set_size(size);
    let _ = bar.set_position(pos);
}

fn keep_bar_in_place() {
    let (Some(bar), Some((pos, size, _))) = (win("bar"), bar_rect()) else { return };
    if bar.outer_position().ok() != Some(pos) || bar.outer_size().ok() != Some(size) {
        let _ = bar.set_size(size);
        let _ = bar.set_position(pos);
    }
}

// Windows are shown and hidden only through Tauri, never with native calls: Tauri reapplies its own
// idea of a window's visibility whenever it changes the window's style, and would hide a window it
// believes is hidden.
fn create_windows() {
    // The bar is created visible and unfocused (shown without taking focus), already in place.
    let mut builder = page("bar", "bar.html").transparent(true).decorations(false).always_on_top(true).skip_taskbar(true).shadow(false).resizable(false).focused(false).focusable(false).visible(true);
    if let Ok(Some(mon)) = app().primary_monitor() {
        let scale = mon.scale_factor();
        let (pos, size) = (mon.position(), mon.size());
        let h = BAR_HEIGHT + panel_room(size.height as f64 / scale);
        let y = if setting("position") == "bottom" { (pos.y as f64 + size.height as f64) / scale - h } else { pos.y as f64 / scale };
        builder = builder.position(pos.x as f64 / scale, y).inner_size(size.width as f64 / scale, h);
    }
    let bar = builder.build().expect("bar window");
    let _ = bar.set_ignore_cursor_events(true);
    place_bar();

    let launcher = page("launcher", "launcher.html").inner_size(680.0, 520.0).transparent(true).decorations(false).always_on_top(true).skip_taskbar(true).shadow(false).resizable(false).visible(false).build().expect("launcher window");
    let l = launcher.clone();
    launcher.on_window_event(move |e| if let WindowEvent::Focused(false) = e {
        // Focus can flicker away while the launcher is still being brought forward (for example when
        // a second casement.exe exits); take it back instead of closing.
        // Never from inside this handler: changing focus during a focus change hangs the window.
        if now_ms() - LAUNCHER_SHOWN.load(Ordering::SeqCst) < 400 {
            let h = util::hwnd_str(hwnd(&l));
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(30));
                if LAUNCHER_SHOWN.load(Ordering::SeqCst) == 0 { return; }
                util::focus(util::hwnd_from(&h));
                // Something else really took focus (Start, say): close rather than linger unfocused.
                std::thread::sleep(Duration::from_millis(60));
                if util::foreground() != h { hide_launcher(); }
            });
            return;
        }
        if l.is_visible().unwrap_or(false) { LAUNCHER_BLURRED.store(now_ms(), Ordering::SeqCst); }
        let _ = l.hide();
        // A click on the bar (its search button, say) takes focus from the launcher. The bar must
        // not keep it, or the next Windows key tap goes to Windows rather than to the hook.
        std::thread::spawn(|| {
            std::thread::sleep(Duration::from_millis(30));
            let bar = win("bar").map(|b| util::hwnd_str(hwnd(&b)));
            if bar.as_deref() == Some(util::foreground().as_str()) { util::focus(util::hwnd_from(&BEFORE_LAUNCHER.lock().unwrap())); }
        });
    });

    page("chat", "chat.html").title("Casement chat").inner_size(560.0, 640.0).transparent(true).decorations(false).skip_taskbar(true).shadow(false).visible(false).build().expect("chat window");

    // Never focusable, so the app being switched from keeps focus and receives the switch.
    page("switcher", "switcher.html").transparent(true).decorations(false).always_on_top(true).skip_taskbar(true).shadow(false).resizable(false).focused(false).focusable(false).visible(false).build().expect("switcher window");
}

fn open_settings() {
    if let Some(w) = win("settings") {
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let _ = page("settings", "settings.html").title("Casement settings").inner_size(640.0, 800.0).build();
}

/// When the launcher last hid because it lost focus. Pressing the Windows key can take focus away
/// before the key-up toggles the launcher, so a toggle just after that counts as closing it.
static LAUNCHER_BLURRED: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);
static LAUNCHER_SHOWN: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);

/// The window that was in front when the launcher opened.
static BEFORE_LAUNCHER: Mutex<String> = Mutex::new(String::new());

/// Gives focus back before hiding: a focused window that hides hands focus to the next window
/// in line, which can be the Start menu's, and activating that opens Start.
fn hide_launcher() {
    let Some(l) = win("launcher") else { return };
    LAUNCHER_SHOWN.store(0, Ordering::SeqCst);
    if util::foreground_is_own().is_some() { util::focus(util::hwnd_from(&BEFORE_LAUNCHER.lock().unwrap())); }
    let _ = l.hide();
}

fn toggle_launcher() {
    let Some(l) = win("launcher") else { return };
    if l.is_visible().unwrap_or(false) { hide_launcher(); return; }
    if now_ms().saturating_sub(LAUNCHER_BLURRED.load(Ordering::SeqCst)) < 600 { return; }
    if let Ok(Some(mon)) = l.primary_monitor() {
        let scale = mon.scale_factor();
        let (pos, size) = (mon.position(), mon.size());
        let w = (680.0 * scale) as i32;
        let _ = l.set_position(PhysicalPosition::new(pos.x + (size.width as i32 - w) / 2, pos.y + (size.height as f64 * 0.16) as i32));
    }
    if util::foreground_is_own().is_none() { *BEFORE_LAUNCHER.lock().unwrap() = util::foreground(); }
    LAUNCHER_SHOWN.store(now_ms(), Ordering::SeqCst);
    let _ = l.show();
    util::focus(hwnd(&l));
    let _ = app().emit_to("launcher", "launcher", json!({ "open": true }));
}

fn open_switcher(delta: i32) {
    let Some(sw) = win("switcher") else { return };
    if let Ok(Some(mon)) = sw.primary_monitor() {
        let _ = sw.set_position(*mon.position());
        let _ = sw.set_size(*mon.size());
    }
    SWITCHER_OPEN.store(true, Ordering::SeqCst);
    let windows = read_state(|s| s.windows.clone());
    let _ = app().emit_to("switcher", "switcher", json!({ "type": "open", "delta": delta, "windows": windows }));
    let _ = sw.show();
    std::thread::spawn(move || {
        let thumbs: HashMap<String, Option<String>> = windows.iter().map(|w| (w.hwnd.clone(), shell::thumbnail(util::hwnd_from(&w.hwnd)))).collect();
        if SWITCHER_OPEN.load(Ordering::SeqCst) { let _ = app().emit_to("switcher", "thumbs", thumbs); }
    });
}

/// The window that was in front when the chat opened, given focus back when it hides.
static BEFORE_CHAT: Mutex<String> = Mutex::new(String::new());

/// Win+Alt+Space and the launcher's "Ask" open the chat; the shortcut closes it again when it is in front.
fn toggle_chat(text: Option<String>) {
    let Some(c) = win("chat") else { return };
    let front = util::foreground() == util::hwnd_str(hwnd(&c));
    if text.is_none() && front && c.is_visible().unwrap_or(false) { hide_chat(); return; }
    if !c.is_visible().unwrap_or(false) {
        if let Ok(Some(mon)) = c.primary_monitor() {
            let scale = mon.scale_factor();
            let (pos, size) = (mon.position(), mon.size());
            let w = (560.0 * scale) as i32;
            let _ = c.set_position(PhysicalPosition::new(pos.x + (size.width as i32 - w) / 2, pos.y + (size.height as f64 * 0.14) as i32));
        }
    }
    if util::foreground_is_own().is_none() { *BEFORE_CHAT.lock().unwrap() = util::foreground(); }
    let _ = c.show();
    util::focus(hwnd(&c));
    let _ = app().emit_to("chat", "chat-open", json!({ "text": text }));
}

fn hide_chat() {
    let Some(c) = win("chat") else { return };
    if util::foreground() == util::hwnd_str(hwnd(&c)) { util::focus(util::hwnd_from(&BEFORE_CHAT.lock().unwrap())); }
    let _ = c.hide();
}

fn close_switcher(target: Option<&str>) {
    SWITCHER_OPEN.store(false, Ordering::SeqCst);
    host::end_switcher();
    if let Some(sw) = win("switcher") { let _ = sw.hide(); }
    if let Some(h) = target { util::focus(util::hwnd_from(h)); }
}

fn on_host_event(e: HostEvent) {
    match e {
        HostEvent::Launcher => toggle_launcher(),
        HostEvent::Chat => toggle_chat(None),
        HostEvent::Switcher { kind: "open", delta, .. } => open_switcher(delta),
        HostEvent::Switcher { kind, delta, key } => {
            if SWITCHER_OPEN.load(Ordering::SeqCst) { let _ = app().emit_to("switcher", "switcher", json!({ "type": kind, "delta": delta, "key": key })); }
        }
        // A full-screen game or video covers the bar: drop it below, rather than hiding it, so
        // nothing has to show it again (which would take focus).
        // Windows also announces this for windows that are not full screen (opening Settings, for
        // one), so it is checked against what is really in front.
        HostEvent::Fullscreen(on) => set_bar_covered(on && screen_covered()),
    }
}

fn screen_covered() -> bool {
    let Some(mon) = win("bar").and_then(|b| b.primary_monitor().ok().flatten()) else { return false };
    let (p, z) = (mon.position(), mon.size());
    util::foreground_covers(p.x, p.y, p.x + z.width as i32, p.y + z.height as i32)
}

fn set_bar_covered(on: bool) {
    BAR_HIDDEN.store(on, Ordering::SeqCst);
    if let Some(bar) = win("bar") {
        let _ = bar.set_always_on_top(!on);
        if on {
            util::place_behind_foreground(hwnd(&bar));
            let _ = bar.set_ignore_cursor_events(true);
            // Close whatever was open: the pointer is no longer over the bar.
            let _ = app().emit_to("bar", "pointer-out", ());
        }
    }
}

// ---------- Settings that change behaviour ----------

fn apply_settings(prev: &Value) {
    let next = read_state(|s| s.settings.clone());
    if next["position"] != prev["position"] { place_bar(); }
    if next["hideTaskbar"] != prev["hideTaskbar"] { set_taskbar(next["hideTaskbar"].as_bool().unwrap_or(false)); }
    if next["launchAtLogin"] != prev["launchAtLogin"] {
        let al = app().autolaunch();
        let _ = if next["launchAtLogin"].as_bool().unwrap_or(false) { al.enable() } else { al.disable() };
    }
    if next["city"] != prev["city"] || next["units"] != prev["units"] { std::thread::spawn(refresh_weather); }
    if next["calendars"] != prev["calendars"] { std::thread::spawn(refresh_calendars); }
    if next["lyrics"] != prev["lyrics"] { with_state(|s| s.lyrics = json!([])); }
}

fn set_taskbar(hide: bool) {
    if smoke() { return; }
    if hide {
        shell::hide_taskbar();
        // Remember Windows' own taskbar setting, so a later start can restore it even after a crash.
        SAVED.get().unwrap().lock().unwrap()["taskbarState"] = json!(shell::original_state());
    } else {
        shell::restore_taskbar();
        SAVED.get().unwrap().lock().unwrap()["taskbarState"] = Value::Null;
    }
    persist();
}

fn shutdown() {
    host::remove_appbar();
    shell::restore_taskbar();
}

// ---------- Background work ----------

fn every(period: Duration, mut f: impl FnMut() + Send + 'static) {
    std::thread::spawn(move || loop {
        f();
        std::thread::sleep(period);
    });
}

fn refresh_weather() {
    let (city, units) = read_state(|s| (s.settings["city"].as_str().unwrap_or("").to_string(), s.settings["units"].clone()));
    let w = services::weather(&city, units == "fahrenheit").unwrap_or(Value::Null);
    with_state(|s| s.weather = w);
}

fn refresh_calendars() {
    let (urls, settings) = read_state(|s| (s.settings["calendars"].as_array().cloned().unwrap_or_default(), s.settings.clone()));
    let urls: Vec<String> = urls.iter().filter_map(|u| u.as_str().map(String::from)).collect();
    let mut events = services::ics_calendars(&urls);
    let clients = oauth::build_clients(&settings);
    for p in [oauth::Provider::Google, oauth::Provider::Microsoft] {
        if oauth::connected(p) { events.extend(oauth::events(p, &clients)); }
    }
    *REMOTE_EVENTS.lock().unwrap() = events.into_iter().filter_map(|e| serde_json::to_value(e).ok()).collect();
    refresh_events();
}

fn accounts() -> Value {
    json!({
        "google": oauth::connected(oauth::Provider::Google),
        "microsoft": oauth::connected(oauth::Provider::Microsoft),
        "notifications": NOTIFICATIONS_OK.load(Ordering::SeqCst),
    })
}

static NOTIFICATIONS_OK: AtomicBool = AtomicBool::new(false);

fn start_background() {
    every(Duration::from_millis(700), || {
        let list = shell::windows();
        let day = chrono::Datelike::num_days_from_ce(&chrono::Local::now().date_naive()) as i64;
        extra::count_screen_time(list.iter().find(|w| w.active).map(|w| w.exe.as_str()).unwrap_or(""), 0.7, day);
        let changed = read_state(|s| s.windows != list);
        if changed { with_state(|s| s.windows = list); }
    });

    let mut sampler = system::Sampler::default();
    every(Duration::from_secs(2), move || {
        let s = sampler.sample();
        with_state(|st| {
            let mut history: Vec<Value> = st.system["cpuHistory"].as_array().cloned().unwrap_or_default();
            history.push(json!(s.cpu));
            if history.len() > 24 { history.remove(0); }
            st.system = json!({
                "cpu": s.cpu, "memory": s.memory, "memoryUsedGB": s.memory_used_gb, "cpuHistory": history,
                "disks": s.disks, "netDown": s.net_down, "netUp": s.net_up, "uptime": s.uptime, "processes": s.processes,
            });
            st.battery = json!({ "present": s.battery_present, "percent": s.battery_percent, "charging": s.charging });
        });
    });

    // Widget facts: quick ones every 3 s, slow ones (devices, network, monitor) every 15 s.
    let counters = Mutex::new(extra::Counters::open());
    every(Duration::from_secs(3), move || {
        let fast = counters.lock().unwrap().as_ref().map(|c| c.sample()).unwrap_or(json!({}));
        let mut e = read_state(|s| s.extra.clone());
        for (k, v) in fast.as_object().into_iter().flatten() { e[k] = v.clone(); }
        e["keyboard"] = extra::keyboard();
        e["keepAwake"] = json!(extra::keep_awake());
        e["micMuted"] = json!(extra::microphone_muted());
        e["screenTime"] = extra::screen_time();
        if read_state(|s| s.extra != e) { with_state(|s| s.extra = e); }
    });
    every(Duration::from_secs(15), refresh_extra_slow);

    every(Duration::from_secs(3), || if now_ms() > QUICK_SETTLING.load(Ordering::SeqCst) { refresh_quick() });

    // Checked often, so the island and slider follow the volume keys straight away.
    every(Duration::from_millis(200), || {
        let (level, muted) = system::volume();
        let v = json!({ "level": level, "muted": muted });
        if read_state(|s| s.volume != v) { with_state(|s| s.volume = v); }
    });

    let _ = MEDIA.set(Mutex::new(None));
    let mut last_track = String::new();
    every(Duration::from_secs(1), move || {
        let mut guard = MEDIA.get().unwrap().lock().unwrap();
        let watcher = guard.get_or_insert_with(media::Watcher::new);
        let m = watcher.read();
        drop(guard);
        let track = m.as_ref().map(|m| format!("{}\u{1}{}", m.artist, m.title)).unwrap_or_default();
        let value = m.as_ref().map(|m| { let mut v = serde_json::to_value(m).unwrap(); v["updatedAt"] = json!(now_ms()); v }).unwrap_or(Value::Null);
        with_state(|s| s.media = value);
        if track != last_track {
            last_track = track;
            with_state(|s| s.lyrics = json!([]));
            if let Some(m) = m.filter(|_| setting("lyrics") != false) {
                std::thread::spawn(move || {
                    let lines = services::lyrics(&m.artist, &m.title, &m.album, m.duration);
                    with_state(|s| if s.media["title"] == m.title.as_str() { s.lyrics = serde_json::to_value(lines).unwrap() });
                });
            }
        }
    });

    let mut wallpaper = String::new();
    every(Duration::from_secs(4), move || {
        let key = desktop::wallpaper_key();
        if key == wallpaper { return; }
        wallpaper = key;
        let p = palette::extract(&desktop::wallpaper_pixels());
        with_state(|s| s.palette = p);
        // Sent on its own, only when it changes, so the state pushed every few seconds stays small.
        let image = desktop::wallpaper_image();
        *WALLPAPER.lock().unwrap() = image.clone();
        let _ = app().emit("wallpaper", image);
    });

    let mut notes = desktop::Notifications::open();
    NOTIFICATIONS_OK.store(notes.available(), Ordering::SeqCst);
    with_state(|s| s.accounts = accounts());
    every(Duration::from_secs(2), move || {
        for t in notes.poll() {
            let (codes, notices) = read_state(|s| (s.settings["codesInPill"] != false, s.settings["notificationsInPill"] != false));
            let note = json!({ "app": t.app, "title": t.title, "body": t.body, "at": now_ms() });
            // A focus session holds notifications back from the pill; they still collect in the panel.
            let focusing = read_state(|s| s.timer["label"] == "Focus" && s.timer["finishedAt"].is_null());
            with_state(|s| { s.notices.insert(0, note.clone()); s.notices.truncate(8); });
            if let (Some(code), true) = (&t.code, codes) {
                with_state(|s| s.code = json!({ "value": code, "app": t.app, "at": now_ms() }));
            } else if notices && !focusing {
                with_state(|s| s.notice = note);
            }
        }
    });

    every(Duration::from_secs(20 * 60), refresh_weather);
    every(Duration::from_secs(15 * 60), refresh_calendars);

    every(Duration::from_secs(1), || {
        let timer = read_state(|s| s.timer.clone());
        if timer.is_null() { return; }
        let now = now_ms();
        match timer["finishedAt"].as_i64() {
            None if now >= timer["endsAt"].as_i64().unwrap_or(i64::MAX) => with_state(|s| s.timer["finishedAt"] = json!(now)),
            Some(at) if now - at > 15_000 => with_state(|s| s.timer = Value::Null),
            _ => {}
        }
    });

    // Explorer shows its taskbar again after it restarts or the Start menu opens, and Windows may
    // move the bar out of its strip when the work area changes.
    every(Duration::from_millis(1500), || {
        if shell::taskbar_hidden_wanted() { shell::hide_taskbar(); }
        keep_bar_in_place();
    });

    every(Duration::from_millis(50), || {
        if !DIRTY.swap(false, Ordering::SeqCst) { return; }
        let s = read_state(|s| s.clone());
        let _ = app().emit("state", s);
    });

    start_hit_testing();
}

/// The bar window is taller than the bar so panels can unfold. Clicks pass through it except over
/// what the page reports as solid (islands, the pill, open panels), checked against the cursor here.
fn refresh_extra_slow() {
    let slow = json!({
        "dark": extra::dark_mode(), "recycle": extra::recycle_bin(), "connection": extra::connection(),
        "brightness": extra::brightness(), "devices": extra::device_batteries(), "recent": extra::recent_files(),
    });
    with_state(|s| { if !s.extra.is_object() { s.extra = json!({}); } for (k, v) in slow.as_object().unwrap() { s.extra[k] = v.clone(); } });
}

/// Until when a radio that was just switched is left to settle before it is read again.
static QUICK_SETTLING: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);

fn refresh_quick() {
    let q = json!({ "wifi": quick::radio_on(true), "bluetooth": quick::radio_on(false) });
    if read_state(|s| s.quick != q) { with_state(|s| s.quick = q); }
}

fn start_hit_testing() {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
    let mut inside = false;
    let mut last = (f64::NAN, f64::NAN);
    every(Duration::from_millis(33), move || {
        let Some(bar) = win("bar") else { return };
        if BAR_HIDDEN.load(Ordering::SeqCst) {
            inside = false;
            // Windows does not always announce the end of full screen; notice it here.
            if screen_covered() { return; }
            set_bar_covered(false);
        }
        let mut pt = POINT::default();
        if unsafe { GetCursorPos(&mut pt) }.is_err() { return; }
        let (Ok(origin), Ok(scale)) = (bar.outer_position(), bar.scale_factor()) else { return };
        let (x, y) = ((pt.x - origin.x) as f64 / scale, (pt.y - origin.y) as f64 / scale);
        let now = HIT_RECTS.lock().unwrap().iter().any(|r| x >= r[0] && x <= r[0] + r[2] && y >= r[1] && y <= r[1] + r[3]);
        if now != inside {
            inside = now;
            let _ = bar.set_ignore_cursor_events(!now);
            if !now { let _ = app().emit_to("bar", "pointer-out", ()); }
        }
        if now && (x, y) != last { let _ = app().emit_to("bar", "pointer", json!({ "x": x, "y": y })); }
        last = (x, y);
    });
}

// ---------- Commands from the pages ----------

fn arg<'a>(a: &'a Value, k: &str) -> &'a Value {
    &a[k]
}

fn s(a: &Value, k: &str) -> String {
    a[k].as_str().unwrap_or("").to_string()
}

#[tauri::command(async)]
fn call(cmd: String, args: Value) -> Result<Value, String> {
    let a = &args;
    let ok = Ok(Value::Null);
    match cmd.as_str() {
        "getState" => Ok(serde_json::to_value(read_state(|s| s.clone())).unwrap()),
        "wallpaper" => Ok(json!(*WALLPAPER.lock().unwrap())),
        "hitRects" => {
            *HIT_RECTS.lock().unwrap() = serde_json::from_value(arg(a, "rects").clone()).unwrap_or_default();
            ok
        }
        "focusWindow" => {
            let h = s(a, "hwnd");
            let active = read_state(|st| st.windows.iter().any(|w| w.hwnd == h && w.active));
            if active { unsafe { let _ = windows::Win32::UI::WindowsAndMessaging::ShowWindow(util::hwnd_from(&h), windows::Win32::UI::WindowsAndMessaging::SW_MINIMIZE); } } else { util::focus(util::hwnd_from(&h)); }
            ok
        }
        "focus" => { util::focus(util::hwnd_from(&s(a, "hwnd"))); ok }
        // The bar never takes focus, like the taskbar, except while someone types in its input field.
        "barKeyboard" => {
            if let Some(bar) = win("bar") {
                let on = a["on"].as_bool().unwrap_or(false);
                // Hand focus back to the app that had it once typing ends, so the bar never keeps it.
                static BEFORE: Mutex<String> = Mutex::new(String::new());
                if on { *BEFORE.lock().unwrap() = util::foreground(); }
                let _ = bar.set_focusable(on);
                if on { let _ = bar.set_focus(); }
                else if util::foreground_is_own().is_some() { util::focus(util::hwnd_from(&BEFORE.lock().unwrap())); }
            }
            ok
        }
        "media" => {
            if let Some(w) = MEDIA.get().and_then(|m| m.lock().ok()).as_ref().and_then(|g| g.as_ref().map(|w| { w.control(&s(a, "action")); })) { let _ = w; }
            ok
        }
        "volume" => {
            system::set_volume(a["level"].as_f64(), a["muted"].as_bool());
            let (level, muted) = system::volume();
            with_state(|st| st.volume = json!({ "level": level, "muted": muted }));
            ok
        }
        "timerStart" => {
            let secs = a["seconds"].as_f64().unwrap_or(60.0);
            let label = a["label"].as_str().unwrap_or("Timer").to_string();
            with_state(|st| st.timer = json!({ "label": label, "duration": secs, "endsAt": now_ms() + (secs * 1000.0) as i64 }));
            ok
        }
        "timerCancel" => { with_state(|st| st.timer = Value::Null); ok }
        "todoAdd" => {
            let text = s(a, "text");
            with_state(|st| st.todos.as_array_mut().unwrap().push(json!({ "id": now_ms().to_string(), "text": text, "done": false })));
            persist();
            toast("Added to your to-dos");
            ok
        }
        "todoToggle" | "todoRemove" => {
            let id = s(a, "id");
            with_state(|st| {
                let todos = st.todos.as_array_mut().unwrap();
                if cmd == "todoRemove" { todos.retain(|t| t["id"] != id.as_str()); }
                else if let Some(t) = todos.iter_mut().find(|t| t["id"] == id.as_str()) { t["done"] = json!(!t["done"].as_bool().unwrap_or(false)); }
            });
            persist();
            ok
        }
        "eventAdd" => {
            let (title, start) = (s(a, "title"), a["start"].as_i64().unwrap_or(0));
            SAVED.get().unwrap().lock().unwrap()["localEvents"].as_array_mut().unwrap().push(json!({ "id": format!("local-{}", now_ms()), "title": title, "start": start, "end": start + 3_600_000, "allDay": false, "source": "local" }));
            persist();
            refresh_events();
            toast(&format!("Added {title}"));
            ok
        }
        "stashAdd" => {
            let paths: Vec<Value> = a["paths"].as_array().cloned().unwrap_or_default();
            with_state(|st| { let list = st.stash.as_array_mut().unwrap(); for p in paths { if !list.contains(&p) { list.push(p); } } });
            persist();
            ok
        }
        "stashRemove" => { let p = s(a, "path"); with_state(|st| st.stash.as_array_mut().unwrap().retain(|x| x != p.as_str())); persist(); ok }
        "stashOpen" => { util::open(&s(a, "path")); ok }
        "stashReveal" => { util::reveal(&s(a, "path")); ok }
        "settingsSet" => {
            let prev = read_state(|st| st.settings.clone());
            with_state(|st| if let (Some(dst), Some(src)) = (st.settings.as_object_mut(), a["patch"].as_object()) { for (k, v) in src { dst.insert(k.clone(), v.clone()); } });
            persist();
            apply_settings(&prev);
            ok
        }
        "secretSet" => {
            secrets::set(&s(a, "name"), a["value"].as_str());
            with_state(|st| st.secrets = secrets::names());
            ok
        }
        "accountConnect" => {
            let p = oauth::Provider::parse(&s(a, "provider")).ok_or("unknown provider")?;
            let clients = oauth::build_clients(&setting_all());
            oauth::connect(p, &clients)?;
            with_state(|st| st.accounts = accounts());
            std::thread::spawn(refresh_calendars);
            ok
        }
        "accountDisconnect" => {
            if let Some(p) = oauth::Provider::parse(&s(a, "provider")) { oauth::disconnect(p); }
            with_state(|st| st.accounts = accounts());
            std::thread::spawn(refresh_calendars);
            ok
        }
        "httpGet" => {
            let headers: HashMap<String, String> = serde_json::from_value(a["headers"].clone()).unwrap_or_default();
            Ok(services::http_get(&s(a, "url"), &headers, secrets::get))
        }
        "ping" => Ok(json!(services::ping(&s(a, "host")))),
        "copy" => { let text = s(a, "text"); if util::copy_text(&text) { toast(&format!("Copied {text}")); } ok }
        "codeCopy" => {
            let code = read_state(|st| st.code["value"].as_str().unwrap_or("").to_string());
            if !code.is_empty() && util::copy_text(&code) { with_state(|st| st.code = Value::Null); toast(&format!("Copied {code}")); }
            ok
        }
        "quickToggle" => {
            let what = s(a, "what");
            let on = !read_state(|st| st.quick[&what].as_bool().unwrap_or(false));
            // Switching waits until the radio has settled (seconds, for Bluetooth coming on), so the
            // tile shows the switch first and a check once it is done corrects it if it failed.
            with_state(|st| st.quick[&what] = json!(on));
            QUICK_SETTLING.store(now_ms() + 4000, Ordering::SeqCst);
            std::thread::spawn(move || {
                quick::set_radio(what == "wifi", on);
                std::thread::sleep(Duration::from_secs(1));
                refresh_quick();
            });
            ok
        }
        // Windows' own sound output picker (Win+Ctrl+V).
        "audioPicker" => { util::send_keys(&[(0x5B, false), (0x11, false), (0x56, false), (0x56, true), (0x11, true), (0x5B, true)]); ok }
        // Actions behind the library widgets and quick controls.
        "winAction" => {
            let e = read_state(|st| st.extra.clone());
            match s(a, "what").as_str() {
                "keepAwake" => extra::set_keep_awake(e["keepAwake"] != true),
                "dark" => extra::set_dark_mode(e["dark"] != true),
                "keyboard" => extra::next_keyboard(),
                "mic" => extra::set_microphone_muted(e["micMuted"] != true),
                "brightness" => { let level = a["level"].as_f64().unwrap_or(50.0) as u32; std::thread::spawn(move || extra::set_brightness(level)); }
                "desktop" => util::send_keys(&[(0x5B, false), (0x44, false), (0x44, true), (0x5B, true)]),
                "osk" => util::send_keys(&[(0x5B, false), (0x11, false), (0x4F, false), (0x4F, true), (0x11, true), (0x5B, true)]), // Win+Ctrl+O toggles it
                "recycle" => util::open("shell:RecycleBinFolder"),
                _ => {}
            }
            // Show the switch at once rather than at the next check.
            match s(a, "what").as_str() {
                "keepAwake" => with_state(|st| st.extra["keepAwake"] = json!(extra::keep_awake())),
                "mic" => with_state(|st| st.extra["micMuted"] = json!(extra::microphone_muted())),
                "dark" => with_state(|st| st.extra["dark"] = json!(extra::dark_mode())),
                "brightness" => with_state(|st| st.extra["brightness"] = a["level"].clone()),
                _ => {}
            }
            ok
        }
        // Plan usage that Claude Code and Codex log on this PC; reading the logs can take a moment.
        "aiUsage" => {
            let tool = s(a, "tool");
            Ok(std::thread::spawn(move || if tool == "codex" { ai::codex() } else { ai::claude_code() }).join().unwrap_or(Value::Null))
        }
        "chatSend" => {
            let (id, provider, model) = (s(a, "id"), s(a, "provider"), s(a, "model"));
            let messages = a["messages"].as_array().cloned().unwrap_or_default();
            std::thread::spawn(move || chat::send(id, provider, model, messages, secrets::get, |v| { let _ = app().emit_to("chat", "chat", v); }));
            ok
        }
        "chatStop" => { chat::stop(); ok }
        "chatOpen" => { let text = a["text"].as_str().map(str::to_string); let _ = app().run_on_main_thread(move || toggle_chat(text)); ok }
        "chatHide" => { hide_chat(); ok }
        "noticesClear" => { with_state(|st| st.notices.clear()); ok }
        "dismiss" => { with_state(|st| { st.code = Value::Null; st.notice = Value::Null; }); ok }
        "openSettings" => { run_main(open_settings); ok }
        "openLauncher" => { run_main(toggle_launcher); ok }
        "launcherHide" => { hide_launcher(); ok }
        // Casement's keyboard hook never sees keys pressed while the launcher has focus, so the page
        // reports the Windows key going down. A dummy key pressed while it is held makes Windows
        // treat the press as a shortcut rather than a tap, so Start does not open when it is let go.
        "launcherWinKey" => { util::send_keys(&[(0xE8, false), (0xE8, true)]); hide_launcher(); ok }
        "openUri" => { util::open(&s(a, "uri")); ok }
        "lock" => { unsafe { let _ = windows::Win32::System::Shutdown::LockWorkStation(); } ok }
        "apps" => Ok(serde_json::to_value(std::thread::spawn(shell::apps).join().unwrap_or_default()).unwrap()),
        "launch" => { shell::launch(&s(a, "path")); ok }
        "switcherPick" => { close_switcher(a["hwnd"].as_str()); ok }
        "closeWindow" => {
            unsafe { let _ = windows::Win32::UI::WindowsAndMessaging::PostMessageW(Some(util::hwnd_from(&s(a, "hwnd"))), windows::Win32::UI::WindowsAndMessaging::WM_CLOSE, Default::default(), Default::default()); }
            ok
        }
        "quit" => { shutdown(); app().exit(0); ok }
        _ => Err(format!("unknown command {cmd}")),
    }
}

fn setting_all() -> Value {
    read_state(|s| s.settings.clone())
}

fn run_main(f: fn()) {
    let _ = app().run_on_main_thread(f);
}

// ---------- Start ----------

fn smoke() -> bool {
    std::env::args().any(|a| a == "--smoke")
}

/// `--smoke <file>`: run for a while without touching the taskbar or keyboard, write what Casement
/// saw to the file, and quit. CI uses it to check the Windows parts work on a real Windows machine.
fn run_smoke() {
    let out = std::env::args().skip_while(|a| a != "--smoke").nth(1).unwrap_or_else(|| "smoke.json".into());
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(10));
        let apps = std::thread::spawn(shell::apps).join().unwrap_or_default();
        let report = read_state(|s| json!({
            "windows": s.windows.len(),
            "windowTitles": s.windows.iter().map(|w| w.title.clone()).collect::<Vec<_>>(),
            "windowIcons": s.windows.iter().filter(|w| w.icon.is_some()).count(),
            "apps": apps.len(),
            "appIcons": apps.iter().filter(|a| a.icon.is_some()).count(),
            "system": s.system, "battery": s.battery, "volume": s.volume,
            "palette": s.palette, "weather": s.weather["place"], "media": s.media["title"],
            "notifications": s.accounts["notifications"],
        }));
        let _ = std::fs::write(&out, serde_json::to_vec_pretty(&report).unwrap_or_default());
        shutdown();
        std::process::exit(0);
    });
}

fn main() {
    std::panic::set_hook(Box::new(|info| {
        shutdown();
        eprintln!("{info}");
    }));

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|_, argv, _| {
            // `casement.exe --quit` asks the running Casement to quit and put the taskbar back.
            if argv.iter().any(|a| a == "--quit") { shutdown(); app().exit(0); } else { toggle_launcher(); }
        }))
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        .invoke_handler(tauri::generate_handler![call])
        .setup(|a| {
            let _ = APP.set(a.handle().clone());
            secrets::init(data_dir());
            let saved = load_saved();
            let settings = saved["settings"].clone();
            let _ = STATE.set(Mutex::new(AppState {
                settings: settings.clone(),
                windows: vec![],
                media: Value::Null,
                lyrics: json!([]),
                system: json!({ "cpu": 0, "memory": 0, "memoryUsedGB": 0, "cpuHistory": [], "disks": [], "netDown": 0, "netUp": 0, "uptime": 0, "processes": 0 }),
                battery: json!({ "present": false, "percent": 100, "charging": false }),
                volume: json!({ "level": 0, "muted": false }),
                quick: json!({}),
                extra: json!({}),
                weather: Value::Null,
                events: vec![],
                todos: saved["todos"].clone(),
                timer: Value::Null,
                stash: saved["stash"].clone(),
                palette: palette::Palette::default(),
                toast: Value::Null,
                code: Value::Null,
                notice: Value::Null,
                notices: vec![],
                accounts: json!({}),
                secrets: secrets::names(),
            }));
            // A crash in an earlier run may have left the taskbar hidden: put back Windows' own setting first.
            if let Some(st) = saved["taskbarState"].as_u64() {
                shell::seed_original_state(st as u32);
                shell::restore_taskbar();
            }
            let welcomed = saved["welcomed"].as_bool().unwrap_or(false);
            let _ = SAVED.set(Mutex::new(saved));
            with_state(|s| s.accounts = accounts());

            // The host window owns the bar's reserved strip of screen, so it must exist before the bar.
            let (tx, rx) = std::sync::mpsc::channel();
            host::start(tx);
            std::thread::spawn(move || for e in rx { on_host_event(e) });
            host::wait_ready();

            // WebView2 hands focus to a hidden Casement window while the pages load; give it back
            // to whatever was in front, so keys typed right after start still reach it.
            let before = util::foreground();
            create_windows();
            std::thread::spawn(move || for _ in 0..40 {
                std::thread::sleep(Duration::from_millis(150));
                if util::foreground_is_own() == Some(true) { util::focus(util::hwnd_from(&before)); }
            });
            start_background();
            refresh_events();
            std::thread::spawn(refresh_weather);
            std::thread::spawn(refresh_calendars);

            if smoke() {
                host::configure(false, false);
                run_smoke();
                return Ok(());
            }
            if settings["hideTaskbar"].as_bool().unwrap_or(true) { set_taskbar(true); }

            let menu = tauri::menu::MenuBuilder::new(a)
                .text("launcher", "Open launcher")
                .text("settings", "Settings")
                .separator()
                .text("quit", "Quit Casement")
                .build()?;
            tauri::tray::TrayIconBuilder::new()
                .icon(a.default_window_icon().unwrap().clone())
                .tooltip("Casement")
                .menu(&menu)
                .on_menu_event(|_, e| match e.id().as_ref() {
                    "launcher" => toggle_launcher(),
                    "settings" => open_settings(),
                    "quit" => { shutdown(); app().exit(0); }
                    _ => {}
                })
                .build(a)?;

            if !welcomed {
                SAVED.get().unwrap().lock().unwrap()["welcomed"] = json!(true);
                persist();
                open_settings();
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Casement failed to start")
        .run(|_, e| {
            if let tauri::RunEvent::ExitRequested { api, code, .. } = &e {
                // Closing the settings window must not quit the bar.
                if code.is_none() { api.prevent_exit(); }
            }
            if let tauri::RunEvent::Exit = e { shutdown(); }
        });
}
