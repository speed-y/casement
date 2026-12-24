//! A hidden window with its own message loop. It owns the low-level keyboard hook (which needs a
//! message loop on its thread) and the app bar registration that reserves the bar's strip of screen.
//!
//! The hook turns a tap of the Windows key into the launcher, and Alt+Tab into Casement's switcher.
//! Every other key combination passes through untouched.

use super::util::send_keys;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Mutex, OnceLock};
use windows::core::w;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::{GetCurrentThread, GetCurrentThreadId, SetThreadPriority, THREAD_PRIORITY_TIME_CRITICAL};
use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
use windows::Win32::UI::Shell::{SHAppBarMessage, ABE_BOTTOM, ABE_TOP, ABM_NEW, ABM_QUERYPOS, ABM_REMOVE, ABM_SETPOS, APPBARDATA};
use windows::Win32::UI::WindowsAndMessaging::*;

#[derive(Debug, Clone)]
pub enum HostEvent {
    Launcher,
    LauncherClose,
    Switcher { kind: &'static str, delta: i32, key: Option<String> },
    Fullscreen(bool),
}

static EVENTS: OnceLock<Mutex<Sender<HostEvent>>> = OnceLock::new();
static HOST: AtomicIsize = AtomicIsize::new(0);
static CALLBACK_MSG: AtomicU32 = AtomicU32::new(0);
static LAUNCHER_ON: AtomicBool = AtomicBool::new(true);
static SWITCHER_ON: AtomicBool = AtomicBool::new(true);
static APPBAR: Mutex<Option<(u32, i32)>> = Mutex::new(None);

// Key state, touched only on the hook's thread.
static WIN_DOWN: AtomicBool = AtomicBool::new(false);
static WIN_COMBO: AtomicBool = AtomicBool::new(false);
/// The Windows key went down while the launcher was open, and Windows was not told.
static WIN_HELD: AtomicBool = AtomicBool::new(false);
static LAUNCHER: AtomicIsize = AtomicIsize::new(0);
static ALT_DOWN: AtomicBool = AtomicBool::new(false);
static ALT_USED: AtomicBool = AtomicBool::new(false);
static SWITCHING: AtomicBool = AtomicBool::new(false);

const VK_TAB: u32 = 0x09;
const VK_SHIFT: i32 = 0x10;
const VK_LSHIFT: u32 = 0xA0;
const VK_RSHIFT: u32 = 0xA1;
const VK_MENU: u32 = 0x12;
const VK_LMENU: u32 = 0xA4;
const VK_RMENU: u32 = 0xA5;
const VK_LWIN: u32 = 0x5B;
const VK_RWIN: u32 = 0x5C;
/// An unassigned key code. Pressing it between Win down and up stops the Start menu opening, and
/// between Alt down and up stops the focused app's menu bar activating.
const VK_NONE: u16 = 0xE8;

fn emit(e: HostEvent) {
    if let Some(tx) = EVENTS.get() {
        let _ = tx.lock().unwrap().send(e);
    }
}

pub fn host_hwnd() -> HWND {
    HWND(HOST.load(Ordering::SeqCst) as *mut _)
}

pub fn start(events: Sender<HostEvent>) {
    let _ = EVENTS.set(Mutex::new(events));
    std::thread::spawn(|| unsafe {
        let instance = GetModuleHandleW(None).unwrap_or_default();
        let class = w!("CasementHost");
        let wc = WNDCLASSW { lpfnWndProc: Some(wndproc), hInstance: instance.into(), lpszClassName: class, ..Default::default() };
        RegisterClassW(&wc);
        let Ok(hwnd) = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, class, w!("Casement"), WS_POPUP, 0, 0, 0, 0, None, None, Some(instance.into()), None) else { return };
        CALLBACK_MSG.store(RegisterWindowMessageW(w!("CasementAppBar")), Ordering::SeqCst);
        HOST.store(hwnd.0 as isize, Ordering::SeqCst);
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    });
    // The keyboard hook gets a thread of its own. Windows lets a key through anyway when the hook
    // answers late, so it must never wait behind the appbar window's talks with Explorer.
    std::thread::spawn(|| unsafe {
        let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL);
        HOOK_THREAD.store(GetCurrentThreadId(), Ordering::SeqCst);
        let instance = GetModuleHandleW(None).unwrap_or_default();
        let install = || SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard), Some(instance.into()), 0).ok();
        let mut hook = install();
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            if msg.message == WM_REHOOK {
                if let Some(h) = hook.take() { let _ = UnhookWindowsHookEx(h); }
                hook = install();
                super::util::trace("rehooked");
            } else {
                DispatchMessageW(&msg);
            }
        }
        if let Some(h) = hook { let _ = UnhookWindowsHookEx(h); }
    });
}

/// Waits up to two seconds for the host window and its message loop to exist.
pub fn wait_ready() {
    for _ in 0..200 {
        if HOST.load(Ordering::SeqCst) != 0 && CALLBACK_MSG.load(Ordering::SeqCst) != 0 { return; }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
}

static HOOK_THREAD: AtomicU32 = AtomicU32::new(0);
const WM_REHOOK: u32 = WM_APP + 1;

/// Puts Casement's keyboard hook first in line again. Windows asks the newest hook first, and the
/// launcher's web view installs one when it takes focus that lets keys through without asking
/// the hooks installed before it, so Casement would never see a Windows key pressed in the launcher.
pub fn rehook() {
    let tid = HOOK_THREAD.load(Ordering::SeqCst);
    if tid != 0 { unsafe { let _ = PostThreadMessageW(tid, WM_REHOOK, WPARAM(0), LPARAM(0)); } }
}

/// The launcher window: while it is open, the Windows key only closes it.
pub fn set_launcher(h: HWND) { LAUNCHER.store(h.0 as isize, Ordering::SeqCst); }

pub fn configure(launcher: bool, switcher: bool) {
    LAUNCHER_ON.store(launcher, Ordering::SeqCst);
    SWITCHER_ON.store(switcher, Ordering::SeqCst);
}

pub fn end_switcher() {
    SWITCHING.store(false, Ordering::SeqCst);
}

unsafe extern "system" fn keyboard(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code < 0 { return CallNextHookEx(None, code, wparam, lparam); }
    let k = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
    if k.flags.0 & LLKHF_INJECTED.0 != 0 && k.dwExtraInfo == super::util::OWN_INPUT { return CallNextHookEx(None, code, wparam, lparam); }
    let msg = wparam.0 as u32;
    let down = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
    let vk = k.vkCode;
    let pass = || CallNextHookEx(None, code, wparam, lparam);

    if vk == VK_LWIN || vk == VK_RWIN {
        let launcher = HWND(LAUNCHER.load(Ordering::SeqCst) as *mut _);
        super::util::trace(&format!("win {} launcher={:?} visible={} fg={:?} held={} down_before={}", if down { "down" } else { "up" }, launcher.0, IsWindowVisible(launcher).as_bool(), GetForegroundWindow().0, WIN_HELD.load(Ordering::SeqCst), WIN_DOWN.load(Ordering::SeqCst)));
        if down {
            if !WIN_DOWN.swap(true, Ordering::SeqCst) {
                WIN_COMBO.store(false, Ordering::SeqCst);
                // With the launcher open, Windows never sees this press, so it cannot open Start.
                let held = LAUNCHER_ON.load(Ordering::SeqCst) && IsWindowVisible(launcher).as_bool();
                WIN_HELD.store(held, Ordering::SeqCst);
                // A lone Windows key opens Start whenever the launcher has focus, even with the key
                // hidden from Windows, so the launcher closes (handing focus back) on the way down.
                if held { emit(HostEvent::LauncherClose); }
            }
            if WIN_HELD.load(Ordering::SeqCst) { return LRESULT(1); }
        } else {
            WIN_DOWN.store(false, Ordering::SeqCst);
            if WIN_HELD.swap(false, Ordering::SeqCst) { return LRESULT(1); }
            if LAUNCHER_ON.load(Ordering::SeqCst) && !WIN_COMBO.load(Ordering::SeqCst) {
                send_keys(&[(VK_NONE, false), (VK_NONE, true), (vk as u16, true)]);
                emit(HostEvent::Launcher);
                return LRESULT(1);
            }
        }
        return pass();
    }
    if WIN_DOWN.load(Ordering::SeqCst) && down {
        WIN_COMBO.store(true, Ordering::SeqCst);
        // A shortcut such as Win+E while the launcher is open: tell Windows about the held key now.
        if WIN_HELD.swap(false, Ordering::SeqCst) {
            send_keys(&[(VK_LWIN as u16, false), (vk as u16, false)]);
            return LRESULT(1);
        }
    }

    if vk == VK_LMENU || vk == VK_RMENU || vk == VK_MENU {
        if down {
            ALT_DOWN.store(true, Ordering::SeqCst);
        } else {
            ALT_DOWN.store(false, Ordering::SeqCst);
            if SWITCHING.load(Ordering::SeqCst) { emit(HostEvent::Switcher { kind: "commit", delta: 0, key: None }); }
            if ALT_USED.swap(false, Ordering::SeqCst) {
                SWITCHING.store(false, Ordering::SeqCst);
                send_keys(&[(VK_NONE, false), (VK_NONE, true), (vk as u16, true)]);
                return LRESULT(1);
            }
        }
        return pass();
    }

    if SWITCHER_ON.load(Ordering::SeqCst) && ALT_DOWN.load(Ordering::SeqCst) && vk == VK_TAB {
        if down {
            let back = (GetAsyncKeyState(VK_SHIFT) as u16 & 0x8000) != 0;
            let was = SWITCHING.swap(true, Ordering::SeqCst);
            ALT_USED.store(true, Ordering::SeqCst);
            emit(HostEvent::Switcher { kind: if was { "move" } else { "open" }, delta: if back { -1 } else { 1 }, key: None });
        }
        return LRESULT(1);
    }

    if SWITCHING.load(Ordering::SeqCst) && vk != VK_LSHIFT && vk != VK_RSHIFT && vk != VK_SHIFT as u32 {
        if down {
            if let Some(name) = key_name(vk) {
                if name == "Escape" { SWITCHING.store(false, Ordering::SeqCst); }
                emit(HostEvent::Switcher { kind: "key", delta: 0, key: Some(name) });
            }
        }
        return LRESULT(1);
    }
    pass()
}

fn key_name(vk: u32) -> Option<String> {
    Some(match vk {
        0x41..=0x5A => ((vk as u8 + 32) as char).to_string(),
        0x30..=0x39 => (vk as u8 as char).to_string(),
        0x20 => " ".into(),
        0x08 => "Backspace".into(),
        0x1B => "Escape".into(),
        0x0D => "Enter".into(),
        0x2E => "Delete".into(),
        0x25 => "ArrowLeft".into(),
        0x26 => "ArrowUp".into(),
        0x27 => "ArrowRight".into(),
        0x28 => "ArrowDown".into(),
        _ => return None,
    })
}

unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let cb = CALLBACK_MSG.load(Ordering::SeqCst);
    if cb != 0 && msg == cb {
        match wparam.0 as u32 {
            1 /* ABN_POSCHANGED */ => place(),
            2 /* ABN_FULLSCREENAPP */ => emit(HostEvent::Fullscreen(lparam.0 != 0)),
            _ => {}
        }
        return LRESULT(0);
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

fn data() -> APPBARDATA {
    APPBARDATA { cbSize: std::mem::size_of::<APPBARDATA>() as u32, hWnd: host_hwnd(), uCallbackMessage: CALLBACK_MSG.load(Ordering::SeqCst), ..Default::default() }
}

/// Reserves a strip at the top or bottom of the primary screen, so maximised windows stop at the bar.
pub fn set_appbar(bottom: bool, height: i32) {
    let mut a = APPBAR.lock().unwrap();
    if a.is_none() {
        let mut d = data();
        unsafe { SHAppBarMessage(ABM_NEW, &mut d) };
    }
    *a = Some((if bottom { ABE_BOTTOM } else { ABE_TOP }, height));
    drop(a);
    place();
}

fn place() {
    let Some((edge, height)) = *APPBAR.lock().unwrap() else { return };
    unsafe {
        let (w, h) = (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN));
        let mut d = data();
        d.uEdge = edge;
        let fit = |rc: &mut RECT| if edge == ABE_TOP { rc.bottom = rc.top + height } else { rc.top = rc.bottom - height };
        d.rc = RECT { left: 0, top: 0, right: w, bottom: h };
        fit(&mut d.rc);
        SHAppBarMessage(ABM_QUERYPOS, &mut d);
        fit(&mut d.rc);
        SHAppBarMessage(ABM_SETPOS, &mut d);
    }
}

pub fn remove_appbar() {
    if APPBAR.lock().unwrap().take().is_some() {
        let mut d = data();
        unsafe { SHAppBarMessage(ABM_REMOVE, &mut d) };
    }
}
