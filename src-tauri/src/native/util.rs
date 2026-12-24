//! Small Windows helpers: focus, clipboard, opening things, and encrypting secrets for this user.

use windows::core::{HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{HANDLE, HLOCAL, HWND, LocalFree};
use windows::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB};
use windows::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
use windows::Win32::UI::Input::KeyboardAndMouse::{SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::*;

pub fn hwnd_from(s: &str) -> HWND {
    HWND(s.parse::<usize>().unwrap_or(0) as *mut _)
}

pub fn hwnd_str(h: HWND) -> String {
    (h.0 as usize).to_string()
}

pub fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

pub fn from_wide(buf: &[u16]) -> String {
    let end = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

pub fn process_path(pid: u32) -> String {
    unsafe {
        let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return String::new() };
        let mut buf = [0u16; 1024];
        let mut size = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut size).is_ok();
        let _ = windows::Win32::Foundation::CloseHandle(h);
        if ok { String::from_utf16_lossy(&buf[..size as usize]) } else { String::new() }
    }
}

/// Brings a window to the front. Windows only lets the foreground's thread hand over focus,
/// so this borrows that thread's input state for a moment.
pub fn focus(h: HWND) {
    unsafe {
        if !IsWindow(Some(h)).as_bool() { return; }
        if IsIconic(h).as_bool() { let _ = ShowWindow(h, SW_RESTORE); }
        let fg = GetForegroundWindow();
        let fg_thread = GetWindowThreadProcessId(fg, None);
        let me = GetCurrentThreadId();
        let attached = fg_thread != me && AttachThreadInput(me, fg_thread, true).as_bool();
        let _ = SetForegroundWindow(h);
        let _ = BringWindowToTop(h);
        if attached { let _ = AttachThreadInput(me, fg_thread, false); }
        if GetForegroundWindow() != h { SwitchToThisWindow(h, true); }
    }
}

/// Whether the window in front covers the whole of the given screen rectangle, as a full-screen
/// game or video does. The desktop and the taskbar cover it too, but do not count.
pub fn foreground_covers(left: i32, top: i32, right: i32, bottom: i32) -> bool {
    unsafe {
        let fg = GetForegroundWindow();
        let mut class = [0u16; 64];
        let n = GetClassNameW(fg, &mut class) as usize;
        if matches!(from_wide(&class[..n]).as_str(), "Progman" | "WorkerW" | "Shell_TrayWnd" | "") { return false; }
        let mut r = windows::Win32::Foundation::RECT::default();
        if GetWindowRect(fg, &mut r).is_err() { return false; }
        r.left <= left && r.top <= top && r.right >= right && r.bottom >= bottom
    }
}

/// Puts a window directly behind the one in front, so a full-screen app that is not topmost covers it.
pub fn place_behind_foreground(h: HWND) {
    unsafe {
        let fg = GetForegroundWindow();
        if fg != h { let _ = SetWindowPos(h, Some(fg), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE); }
    }
}

/// The window in front, as the string handle the rest of Casement uses.
pub fn foreground() -> String { hwnd_str(unsafe { GetForegroundWindow() }) }

/// Whether Casement owns the window in front, and whether that window is hidden.
pub fn foreground_is_own() -> Option<bool> {
    unsafe {
        let fg = GetForegroundWindow();
        let mut pid = 0u32;
        GetWindowThreadProcessId(fg, Some(&mut pid));
        (pid == std::process::id()).then(|| !IsWindowVisible(fg).as_bool())
    }
}

/// Marks key presses Casement sends itself, so its own hook can tell them apart from real ones
/// and from keys sent by other tools such as AutoHotkey or remote desktop.
pub const OWN_INPUT: usize = 0xCA5E_0001;

pub fn send_keys(keys: &[(u16, bool)]) {
    let inputs: Vec<INPUT> = keys
        .iter()
        .map(|(vk, up)| INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(*vk), wScan: 0, dwFlags: if *up { KEYEVENTF_KEYUP } else { Default::default() }, time: 0, dwExtraInfo: OWN_INPUT } },
        })
        .collect();
    unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
}

pub fn open(target: &str) {
    unsafe {
        ShellExecuteW(None, &HSTRING::from("open"), &HSTRING::from(target), PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL);
    }
}

pub fn reveal(path: &str) {
    unsafe {
        ShellExecuteW(None, &HSTRING::from("open"), &HSTRING::from("explorer.exe"), &HSTRING::from(format!("/select,\"{path}\"")), PCWSTR::null(), SW_SHOWNORMAL);
    }
}

pub fn copy_text(text: &str) -> bool {
    unsafe {
        if OpenClipboard(None).is_err() { return false; }
        let _ = EmptyClipboard();
        let data = wide(text);
        let bytes = data.len() * 2;
        let ok = match GlobalAlloc(GMEM_MOVEABLE, bytes) {
            Ok(mem) => {
                let ptr = GlobalLock(mem) as *mut u16;
                std::ptr::copy_nonoverlapping(data.as_ptr(), ptr, data.len());
                let _ = GlobalUnlock(mem);
                SetClipboardData(13 /* CF_UNICODETEXT */, Some(HANDLE(mem.0))).is_ok()
            }
            Err(_) => false,
        };
        let _ = CloseClipboard();
        ok
    }
}

fn blob(data: &[u8]) -> CRYPT_INTEGER_BLOB {
    CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 }
}

/// Encrypts bytes so only this Windows user can read them back (DPAPI).
pub fn protect(data: &[u8]) -> Option<Vec<u8>> {
    unsafe {
        let mut out = CRYPT_INTEGER_BLOB::default();
        CryptProtectData(&blob(data), PCWSTR::null(), None, None, None, 0, &mut out).ok()?;
        let v = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(Some(HLOCAL(out.pbData as *mut _)));
        Some(v)
    }
}

pub fn unprotect(data: &[u8]) -> Option<Vec<u8>> {
    unsafe {
        let mut out = CRYPT_INTEGER_BLOB::default();
        CryptUnprotectData(&blob(data), None, None, None, None, 0, &mut out).ok()?;
        let v = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(Some(HLOCAL(out.pbData as *mut _)));
        Some(v)
    }
}
