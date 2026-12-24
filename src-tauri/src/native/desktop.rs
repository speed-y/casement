//! The wallpaper, as a small RGBA image for picking colours, and the notifications Windows shows,
//! read from Windows' own notification database on this PC.

use casement_core::{otp, toast};
use rusqlite::{Connection, OpenFlags};
use windows::Win32::Graphics::Gdi::{GetSysColor, COLOR_DESKTOP};
use windows::Win32::UI::WindowsAndMessaging::{SystemParametersInfoW, SPI_GETDESKWALLPAPER, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS};

pub fn wallpaper_path() -> Option<String> {
    let mut buf = [0u16; 1024];
    unsafe {
        let _ = SystemParametersInfoW(SPI_GETDESKWALLPAPER, buf.len() as u32, Some(buf.as_mut_ptr() as *mut _), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0));
    }
    let p = super::util::from_wide(&buf);
    if !p.is_empty() && std::path::Path::new(&p).exists() { return Some(p); }
    let transcoded = std::env::var("APPDATA").ok()? + "\\Microsoft\\Windows\\Themes\\TranscodedWallpaper";
    std::path::Path::new(&transcoded).exists().then_some(transcoded)
}

/// A change key for the wallpaper, so it is only reread when it changes.
pub fn wallpaper_key() -> String {
    match wallpaper_path() {
        Some(p) => {
            let modified = std::fs::metadata(&p).and_then(|m| m.modified()).map(|t| format!("{t:?}")).unwrap_or_default();
            format!("{p}:{modified}")
        }
        None => format!("color:{}", unsafe { GetSysColor(COLOR_DESKTOP) }),
    }
}

pub fn wallpaper_pixels() -> Vec<u8> {
    if let Some(img) = wallpaper_path().and_then(|p| std::fs::read(p).ok()).and_then(|b| image::load_from_memory(&b).ok()) {
        return img.resize_exact(96, 54, image::imageops::FilterType::Triangle).to_rgba8().into_raw();
    }
    let c = unsafe { GetSysColor(COLOR_DESKTOP) };
    [(c & 0xFF) as u8, ((c >> 8) & 0xFF) as u8, ((c >> 16) & 0xFF) as u8, 255].repeat(96 * 54)
}

/// The wallpaper at up to 1600 pixels wide, as a JPEG data URL, for the frosted-glass backgrounds
/// the pages draw inside their islands and panels.
pub fn wallpaper_image() -> Option<String> {
    use base64::Engine;
    let img = image::load_from_memory(&std::fs::read(wallpaper_path()?).ok()?).ok()?;
    let img = if img.width() > 1600 { img.resize(1600, 1600 * img.height() / img.width(), image::imageops::FilterType::Triangle) } else { img };
    let mut out = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgb8(img.to_rgb8()).write_to(&mut out, image::ImageFormat::Jpeg).ok()?;
    Some(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(out.into_inner())))
}

#[derive(Debug, Clone)]
pub struct Toast {
    pub app: String,
    pub title: String,
    pub body: String,
    pub code: Option<String>,
}

/// Reads new toasts from %LOCALAPPDATA%\Microsoft\Windows\Notifications\wpndatabase.db.
/// Windows keeps every toast there; opening it read-only does not disturb it.
pub struct Notifications {
    conn: Option<Connection>,
    last_id: i64,
}

impl Notifications {
    pub fn open() -> Self {
        let path = std::env::var("LOCALAPPDATA").unwrap_or_default() + "\\Microsoft\\Windows\\Notifications\\wpndatabase.db";
        let conn = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX).ok();
        let last_id = conn.as_ref().and_then(|c| c.query_row("SELECT IFNULL(MAX(Id), 0) FROM Notification", [], |r| r.get(0)).ok()).unwrap_or(0);
        Notifications { conn, last_id }
    }

    pub fn available(&self) -> bool {
        self.conn.is_some()
    }

    pub fn poll(&mut self) -> Vec<Toast> {
        let Some(conn) = &self.conn else { return vec![] };
        let Ok(mut stmt) = conn.prepare(
            "SELECT n.Id, n.Payload, IFNULL(h.PrimaryId, '') FROM Notification n LEFT JOIN NotificationHandler h ON h.RecordId = n.HandlerId \
             WHERE n.Id > ?1 AND n.Type = 'toast' ORDER BY n.Id",
        ) else { return vec![] };
        let rows: Vec<(i64, Vec<u8>, String)> = stmt
            .query_map([self.last_id], |r| Ok((r.get(0)?, r.get::<_, Vec<u8>>(1).unwrap_or_default(), r.get(2)?)))
            .map(|it| it.filter_map(Result::ok).collect())
            .unwrap_or_default();
        let mut out = Vec::new();
        for (id, payload, app) in rows {
            self.last_id = self.last_id.max(id);
            let texts = toast::toast_texts(&String::from_utf8_lossy(&payload));
            if texts.is_empty() { continue; }
            let all = texts.join(" ");
            out.push(Toast {
                app: short_app(&app),
                title: texts[0].clone(),
                body: texts[1..].join(" "),
                code: otp::find_code(&all).map(|c| c.value),
            });
        }
        out
    }
}

fn short_app(aumid: &str) -> String {
    let name = aumid.split_once('!').map(|(_, b)| b).unwrap_or(aumid);
    let name = name.rsplit(['\\', '/']).next().unwrap_or(name);
    let name = name.strip_suffix(".exe").unwrap_or(name);
    name.rsplit('.').next().unwrap_or(name).to_string()
}
