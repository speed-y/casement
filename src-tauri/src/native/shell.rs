//! Windows, apps and their pictures: the taskbar's window list, window thumbnails, every app in
//! Start's "All apps", their icons, and hiding the Windows taskbar while Casement runs.

use super::util::{hwnd_str, process_path};
use base64::Engine;
use serde::Serialize;
use std::collections::HashMap;
use std::io::Cursor;
use std::sync::Mutex;
use windows::core::{Interface, HSTRING, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, RECT, SIZE};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
use windows::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, COINIT_APARTMENTTHREADED};
use windows::Win32::UI::Shell::*;
use windows::Win32::UI::WindowsAndMessaging::*;

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WindowInfo {
    pub hwnd: String,
    pub title: String,
    pub exe: String,
    pub icon: Option<String>,
    pub active: bool,
    pub minimized: bool,
}

#[derive(Serialize, Clone)]
pub struct AppEntry {
    pub name: String,
    pub path: String,
    pub icon: Option<String>,
}

static ICONS: Mutex<Option<HashMap<String, Option<String>>>> = Mutex::new(None);

fn com() {
    unsafe { let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED); }
}

fn png_data_url(img: &image::RgbaImage) -> Option<String> {
    let mut out = Cursor::new(Vec::new());
    img.write_to(&mut out, image::ImageFormat::Png).ok()?;
    Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(out.into_inner())))
}

/// Copies a 32-bit bitmap into an RGBA image, keeping its transparency.
fn bitmap_to_rgba(hbmp: HBITMAP) -> Option<image::RgbaImage> {
    unsafe {
        let mut bm = BITMAP::default();
        if GetObjectW(hbmp.into(), std::mem::size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as *mut _)) == 0 { return None; }
        let (w, h) = (bm.bmWidth, bm.bmHeight.abs());
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() },
            ..Default::default()
        };
        let mut buf = vec![0u8; (w * h * 4) as usize];
        let dc = GetDC(None);
        let lines = GetDIBits(dc, hbmp, 0, h as u32, Some(buf.as_mut_ptr() as *mut _), &mut info, DIB_RGB_COLORS);
        ReleaseDC(None, dc);
        if lines == 0 { return None; }
        let has_alpha = buf.chunks_exact(4).any(|p| p[3] != 0);
        for p in buf.chunks_exact_mut(4) {
            p.swap(0, 2);
            if !has_alpha { p[3] = 255; }
        }
        image::RgbaImage::from_raw(w as u32, h as u32, buf)
    }
}

fn load_icon(parsing_name: &str) -> Option<String> {
    com();
    unsafe {
        let factory: IShellItemImageFactory = SHCreateItemFromParsingName(&HSTRING::from(parsing_name), None).ok()?;
        let hbmp = factory.GetImage(SIZE { cx: 48, cy: 48 }, SIIGBF_ICONONLY | SIIGBF_BIGGERSIZEOK).ok()?;
        let img = bitmap_to_rgba(hbmp);
        let _ = DeleteObject(hbmp.into());
        png_data_url(&img?)
    }
}

/// The shell's icon for a file or app, without the shortcut arrow, as a PNG data URL. Cached.
pub fn icon_for(parsing_name: &str) -> Option<String> {
    if let Some(hit) = ICONS.lock().unwrap().get_or_insert_with(HashMap::new).get(parsing_name) { return hit.clone(); }
    let icon = load_icon(parsing_name);
    ICONS.lock().unwrap().get_or_insert_with(HashMap::new).insert(parsing_name.to_string(), icon.clone());
    icon
}

fn is_taskbar_window(h: HWND) -> bool {
    unsafe {
        if !IsWindowVisible(h).as_bool() || GetWindowTextLengthW(h) == 0 { return false; }
        if GetWindow(h, GW_OWNER).map(|o| !o.is_invalid()).unwrap_or(false) { return false; }
        let ex = GetWindowLongPtrW(h, GWL_EXSTYLE) as u32;
        let app = ex & WS_EX_APPWINDOW.0 != 0;
        if (ex & WS_EX_TOOLWINDOW.0 != 0 || ex & WS_EX_NOACTIVATE.0 != 0) && !app { return false; }
        let mut cloaked = 0u32;
        let _ = DwmGetWindowAttribute(h, DWMWA_CLOAKED, &mut cloaked as *mut _ as *mut _, 4);
        cloaked == 0
    }
}

fn exe_name(path: &str) -> String {
    std::path::Path::new(path).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default()
}

/// The windows Windows' own taskbar would show, frontmost first.
pub fn windows() -> Vec<WindowInfo> {
    unsafe extern "system" fn cb(h: HWND, l: LPARAM) -> windows::core::BOOL {
        let list = &mut *(l.0 as *mut Vec<HWND>);
        list.push(h);
        true.into()
    }
    let mut all: Vec<HWND> = Vec::new();
    unsafe { let _ = EnumWindows(Some(cb), LPARAM(&mut all as *mut _ as isize)); }
    let fg = unsafe { GetForegroundWindow() };
    let me = std::process::id();
    let mut out = Vec::new();
    for h in all {
        if !is_taskbar_window(h) { continue; }
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(h, Some(&mut pid)) };
        if pid == me { continue; }
        let path = process_path(pid);
        let mut title = vec![0u16; 512];
        let n = unsafe { GetWindowTextW(h, &mut title) } as usize;
        out.push(WindowInfo {
            hwnd: hwnd_str(h),
            title: String::from_utf16_lossy(&title[..n]),
            exe: exe_name(&path),
            icon: if path.is_empty() { None } else { icon_for(&path) },
            active: h == fg,
            minimized: unsafe { IsIconic(h).as_bool() },
        });
    }
    out
}

/// A picture of the window as it looks now, at most 480 pixels wide, as a JPEG data URL.
pub fn thumbnail(h: HWND) -> Option<String> {
    unsafe {
        if !IsWindow(Some(h)).as_bool() || IsIconic(h).as_bool() { return None; }
        let mut r = RECT::default();
        GetWindowRect(h, &mut r).ok()?;
        let (w, ht) = (r.right - r.left, r.bottom - r.top);
        if w <= 0 || ht <= 0 { return None; }
        let screen = GetDC(None);
        let dc = CreateCompatibleDC(Some(screen));
        let bmp = CreateCompatibleBitmap(screen, w, ht);
        let old = SelectObject(dc, bmp.into());
        let ok = PrintWindow(h, dc, PRINT_WINDOW_FLAGS(2 /* PW_RENDERFULLCONTENT */)).as_bool();
        SelectObject(dc, old);
        let _ = DeleteDC(dc);
        ReleaseDC(None, screen);
        let img = if ok { bitmap_to_rgba(bmp) } else { None };
        let _ = DeleteObject(bmp.into());
        let mut img = img?;
        for p in img.pixels_mut() { p.0[3] = 255; }
        let scale = (480.0 / w as f32).min(1.0);
        let small = image::imageops::resize(&img, (w as f32 * scale) as u32, (ht as f32 * scale) as u32, image::imageops::FilterType::Triangle);
        let rgb = image::DynamicImage::ImageRgba8(small).to_rgb8();
        let mut out = Cursor::new(Vec::new());
        rgb.write_to(&mut out, image::ImageFormat::Jpeg).ok()?;
        Some(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(out.into_inner())))
    }
}

/// Every app in Start's "All apps", including Store apps, from the shell's AppsFolder.
pub fn apps() -> Vec<AppEntry> {
    com();
    let mut out = Vec::new();
    unsafe {
        let Ok(folder) = SHGetKnownFolderItem::<IShellItem>(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None) else { return out };
        let Ok(items) = folder.BindToHandler::<_, IEnumShellItems>(None, &BHID_EnumItems) else { return out };
        loop {
            let mut batch: [Option<IShellItem>; 1] = [None];
            let mut fetched = 0u32;
            if items.Next(&mut batch, Some(&mut fetched)).is_err() || fetched == 0 { break; }
            let Some(item) = batch[0].take() else { break };
            let name = take(item.GetDisplayName(SIGDN_NORMALDISPLAY));
            let path = take(item.GetDisplayName(SIGDN_PARENTRELATIVEPARSING));
            if name.is_empty() || path.starts_with("http") || name.to_lowercase().contains("uninstall") { continue; }
            let icon = item.cast::<IShellItemImageFactory>().ok().and_then(|f| {
                let hbmp = f.GetImage(SIZE { cx: 48, cy: 48 }, SIIGBF_ICONONLY | SIIGBF_BIGGERSIZEOK).ok()?;
                let img = bitmap_to_rgba(hbmp);
                let _ = DeleteObject(hbmp.into());
                png_data_url(&img?)
            });
            out.push(AppEntry { name, path, icon });
        }
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out.dedup_by(|a, b| a.name == b.name);
    out
}

fn take(r: windows::core::Result<windows::core::PWSTR>) -> String {
    match r {
        Ok(p) => unsafe {
            let s = p.to_string().unwrap_or_default();
            CoTaskMemFree(Some(p.0 as *const _));
            s
        },
        Err(_) => String::new(),
    }
}

pub fn launch(path: &str) {
    let target = if path.contains(":\\") || path.starts_with("ms-") { path.to_string() } else { format!("shell:AppsFolder\\{path}") };
    super::util::open(&target);
}

// ---------- The Windows taskbar ----------

static TASKBAR_STATE: Mutex<Option<u32>> = Mutex::new(None);

fn taskbars() -> Vec<HWND> {
    let mut v = Vec::new();
    unsafe {
        if let Ok(main) = FindWindowW(&HSTRING::from("Shell_TrayWnd"), PCWSTR::null()) { v.push(main); }
        let mut after: Option<HWND> = None;
        while let Ok(h) = FindWindowExW(None, after, &HSTRING::from("Shell_SecondaryTrayWnd"), PCWSTR::null()) {
            if h.is_invalid() { break; }
            v.push(h);
            after = Some(h);
        }
    }
    v
}

fn taskbar_state(h: HWND, set: Option<u32>) -> u32 {
    let mut d = APPBARDATA { cbSize: std::mem::size_of::<APPBARDATA>() as u32, hWnd: h, ..Default::default() };
    unsafe {
        match set {
            Some(s) => { d.lParam = LPARAM(s as isize); SHAppBarMessage(ABM_SETSTATE, &mut d) as u32 }
            None => SHAppBarMessage(ABM_GETSTATE, &mut d) as u32,
        }
    }
}

/// Hides the taskbar. Auto-hide frees the strip it reserves; hiding the window stops it sliding back in.
pub fn hide_taskbar() {
    let bars = taskbars();
    let Some(main) = bars.first().copied() else { return };
    let mut saved = TASKBAR_STATE.lock().unwrap();
    if saved.is_none() { *saved = Some(taskbar_state(main, None)); }
    taskbar_state(main, Some(1 /* ABS_AUTOHIDE */));
    for b in bars { unsafe { if IsWindowVisible(b).as_bool() { let _ = ShowWindow(b, SW_HIDE); } } }
}

pub fn original_state() -> Option<u32> {
    *TASKBAR_STATE.lock().unwrap()
}

pub fn seed_original_state(state: u32) {
    *TASKBAR_STATE.lock().unwrap() = Some(state);
}

pub fn taskbar_hidden_wanted() -> bool {
    TASKBAR_STATE.lock().unwrap().is_some()
}

/// Puts the taskbar back exactly as it was.
pub fn restore_taskbar() {
    let bars = taskbars();
    for b in &bars { unsafe { let _ = ShowWindow(*b, SW_SHOW); } }
    if let (Some(main), Some(s)) = (bars.first(), TASKBAR_STATE.lock().unwrap().take()) { taskbar_state(*main, Some(s)); }
}
