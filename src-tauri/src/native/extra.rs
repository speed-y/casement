//! Windows facts and switches for the library widgets: graphics load, temperature, the busiest apps,
//! keyboard layout, light or dark mode, keep awake, the Recycle Bin, the network connection, screen
//! brightness, the microphone, device batteries, recently opened files and screen time.

use super::util::{from_wide, wide};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use windows::core::{GUID, PCWSTR};
use windows::Win32::Foundation::{LPARAM, WPARAM};
use windows::Win32::System::Performance::*;
use windows::Win32::UI::WindowsAndMessaging::*;

// ---------- Performance counters ----------

/// Doubles, not capped at 100 (a busy app on several cores goes past it before dividing).
const FMT: PDH_FMT = PDH_FMT(PDH_FMT_DOUBLE.0 | 0x8000);

/// Rate counters need two samples, so one query lives for the whole run and is read every few seconds.
pub struct Counters {
    query: PDH_HQUERY,
    gpu: PDH_HCOUNTER,
    temp: PDH_HCOUNTER,
    cpu: PDH_HCOUNTER,
    mem: PDH_HCOUNTER,
    cores: f64,
}
unsafe impl Send for Counters {}

impl Counters {
    pub fn open() -> Option<Counters> {
        unsafe {
            let mut query = PDH_HQUERY::default();
            if PdhOpenQueryW(PCWSTR::null(), 0, &mut query) != 0 { return None; }
            let add = |path: &str| {
                let mut c = PDH_HCOUNTER::default();
                let p = wide(path);
                PdhAddEnglishCounterW(query, PCWSTR(p.as_ptr()), 0, &mut c);
                c
            };
            let c = Counters {
                query,
                gpu: add(r"\GPU Engine(*engtype_3D)\Utilization Percentage"),
                temp: add(r"\Thermal Zone Information(*)\Temperature"),
                cpu: add(r"\Process(*)\% Processor Time"),
                mem: add(r"\Process(*)\Working Set - Private"),
                cores: std::thread::available_parallelism().map(|n| n.get() as f64).unwrap_or(1.0),
            };
            PdhCollectQueryData(query);
            Some(c)
        }
    }

    fn array(&self, counter: PDH_HCOUNTER) -> Vec<(String, f64)> {
        unsafe {
            let (mut size, mut count) = (0u32, 0u32);
            PdhGetFormattedCounterArrayW(counter, FMT, &mut size, &mut count, None);
            if size == 0 { return vec![]; }
            let mut buf = vec![0u8; size as usize];
            let items = buf.as_mut_ptr() as *mut PDH_FMT_COUNTERVALUE_ITEM_W;
            if PdhGetFormattedCounterArrayW(counter, FMT, &mut size, &mut count, Some(items)) != 0 { return vec![]; }
            (0..count as usize).map(|i| {
                let it = &*items.add(i);
                (it.szName.to_string().unwrap_or_default(), it.FmtValue.Anonymous.doubleValue)
            }).collect()
        }
    }

    /// Graphics load in percent, the hottest thermal zone in °C, and the five busiest apps by
    /// processor and by memory.
    pub fn sample(&self) -> Value {
        unsafe { PdhCollectQueryData(self.query); }
        let gpu: f64 = self.array(self.gpu).iter().map(|(_, v)| v).sum();
        let temp = self.array(self.temp).iter().map(|(_, v)| v - 273.15).fold(f64::NAN, f64::max);
        let top = |counter, scale: f64| {
            let mut by: HashMap<String, f64> = HashMap::new();
            for (name, v) in self.array(counter) {
                let app = name.split('#').next().unwrap_or("").to_string();
                if matches!(app.as_str(), "_Total" | "Idle" | "System" | "") { continue; }
                *by.entry(app).or_default() += v / scale;
            }
            let mut list: Vec<_> = by.into_iter().collect();
            list.sort_by(|a, b| b.1.total_cmp(&a.1));
            list.truncate(5);
            list.into_iter().map(|(name, v)| json!({ "name": name, "value": (v * 10.0).round() / 10.0 })).collect::<Vec<_>>()
        };
        json!({
            "gpu": gpu.min(100.0).round(),
            "temp": if temp.is_finite() && temp > 20.0 { json!(temp.round()) } else { Value::Null },
            "topCpu": top(self.cpu, self.cores),
            "topMem": top(self.mem, 1_048_576.0),
        })
    }
}

// ---------- Keyboard layout ----------

/// The input language of the window in front, such as "EN" (and "en-US" in full).
pub fn keyboard() -> Value {
    unsafe {
        let thread = GetWindowThreadProcessId(GetForegroundWindow(), None);
        let lang = (windows::Win32::UI::Input::KeyboardAndMouse::GetKeyboardLayout(thread).0 as usize & 0xffff) as u32;
        let mut buf = [0u16; 85];
        let n = windows::Win32::Globalization::LCIDToLocaleName(lang, Some(&mut buf), 0);
        let full = if n > 1 { from_wide(&buf[..n as usize - 1]) } else { String::new() };
        json!({ "short": full.split('-').next().unwrap_or("").to_uppercase(), "full": full })
    }
}

/// Asks the window in front to switch to the next input language, as Win+Space does.
pub fn next_keyboard() {
    unsafe { let _ = PostMessageW(Some(GetForegroundWindow()), WM_INPUTLANGCHANGEREQUEST, WPARAM(0), LPARAM(1 /* HKL_NEXT */)); }
}

// ---------- Light or dark ----------

const THEME_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";

fn reg_dword(name: &str) -> Option<u32> {
    use windows::Win32::System::Registry::*;
    let (key, value) = (wide(THEME_KEY), wide(name));
    let mut data = 0u32;
    let mut len = 4u32;
    unsafe { RegGetValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR(value.as_ptr()), RRF_RT_REG_DWORD, None, Some((&mut data as *mut u32).cast()), Some(&mut len)).ok().ok()?; }
    Some(data)
}

pub fn dark_mode() -> Option<bool> { reg_dword("AppsUseLightTheme").map(|v| v == 0) }

/// Switches apps and Windows itself between light and dark, and tells open windows to repaint.
pub fn set_dark_mode(dark: bool) {
    use windows::Win32::System::Registry::*;
    let key = wide(THEME_KEY);
    let light = if dark { 0u32 } else { 1 };
    for name in ["AppsUseLightTheme", "SystemUsesLightTheme"] {
        let n = wide(name);
        unsafe { let _ = RegSetKeyValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR(n.as_ptr()), REG_DWORD.0, Some((&light as *const u32).cast()), 4); }
    }
    let topic = wide("ImmersiveColorSet");
    unsafe { let _ = SendMessageTimeoutW(HWND_BROADCAST, WM_SETTINGCHANGE, WPARAM(0), LPARAM(topic.as_ptr() as isize), SMTO_ABORTIFHUNG, 200, None); }
}

// ---------- Keep awake ----------

static AWAKE: AtomicBool = AtomicBool::new(false);

pub fn keep_awake() -> bool { AWAKE.load(Ordering::SeqCst) }

/// While on, a thread keeps telling Windows the screen is in use, so it neither sleeps nor dims.
pub fn set_keep_awake(on: bool) {
    use windows::Win32::System::Power::{SetThreadExecutionState, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED};
    if AWAKE.swap(on, Ordering::SeqCst) == on || !on { return; }
    std::thread::spawn(|| while AWAKE.load(Ordering::SeqCst) {
        unsafe { SetThreadExecutionState(ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED); }
        std::thread::sleep(std::time::Duration::from_secs(20));
    });
}

// ---------- Recycle Bin ----------

pub fn recycle_bin() -> Value {
    use windows::Win32::UI::Shell::{SHQueryRecycleBinW, SHQUERYRBINFO};
    let mut info = SHQUERYRBINFO { cbSize: std::mem::size_of::<SHQUERYRBINFO>() as u32, ..Default::default() };
    unsafe { if SHQueryRecycleBinW(PCWSTR::null(), &mut info).is_err() { return Value::Null; } }
    json!({ "items": info.i64NumItems, "bytes": info.i64Size })
}

// ---------- Network connection ----------

/// The connection in use: its kind (Wi-Fi or Ethernet), the adapter's name, the Wi-Fi network,
/// the local IPv4 address and the link speed.
pub fn connection() -> Value {
    use windows::Win32::NetworkManagement::IpHelper::*;
    use windows::Win32::Networking::WinSock::{AF_INET, SOCKADDR_IN};
    unsafe {
        let mut size = 16 * 1024u32;
        let mut buf = vec![0u8; size as usize];
        let flags = GAA_FLAG_INCLUDE_GATEWAYS | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_ANYCAST;
        if GetAdaptersAddresses(AF_INET.0 as u32, flags, None, Some(buf.as_mut_ptr().cast()), &mut size) != 0 {
            buf = vec![0u8; size as usize];
            if GetAdaptersAddresses(AF_INET.0 as u32, flags, None, Some(buf.as_mut_ptr().cast()), &mut size) != 0 { return Value::Null; }
        }
        let mut a = buf.as_ptr() as *const IP_ADAPTER_ADDRESSES_LH;
        while !a.is_null() {
            let ad = &*a;
            if ad.OperStatus.0 == 1 && !ad.FirstGatewayAddress.is_null() {
                let wifi = ad.IfType == 71;
                let mut ip = String::new();
                let u = ad.FirstUnicastAddress;
                if !u.is_null() {
                    let sa = (*u).Address.lpSockaddr as *const SOCKADDR_IN;
                    if !sa.is_null() { let b = (*sa).sin_addr.S_un.S_un_b; ip = format!("{}.{}.{}.{}", b.s_b1, b.s_b2, b.s_b3, b.s_b4); }
                }
                return json!({
                    "kind": if wifi { "Wi-Fi" } else { "Ethernet" },
                    "adapter": ad.FriendlyName.to_string().unwrap_or_default(),
                    "ssid": if wifi { wifi_ssid() } else { None },
                    "ip": ip,
                    "mbps": ad.ReceiveLinkSpeed / 1_000_000,
                });
            }
            a = ad.Next;
        }
        Value::Null
    }
}

fn wifi_ssid() -> Option<String> {
    use windows::Win32::NetworkManagement::WiFi::*;
    unsafe {
        let (mut version, mut handle) = (0u32, windows::Win32::Foundation::HANDLE::default());
        if WlanOpenHandle(2, None, &mut version, &mut handle) != 0 { return None; }
        let mut list: *mut WLAN_INTERFACE_INFO_LIST = std::ptr::null_mut();
        let mut ssid = None;
        if WlanEnumInterfaces(handle, None, &mut list) == 0 && !list.is_null() {
            let infos = std::slice::from_raw_parts((*list).InterfaceInfo.as_ptr(), (*list).dwNumberOfItems as usize);
            for info in infos {
                let (mut size, mut data) = (0u32, std::ptr::null_mut());
                if WlanQueryInterface(handle, &info.InterfaceGuid, wlan_intf_opcode_current_connection, None, &mut size, &mut data, None) == 0 && !data.is_null() {
                    let c = &*(data as *const WLAN_CONNECTION_ATTRIBUTES);
                    let s = &c.wlanAssociationAttributes.dot11Ssid;
                    ssid = Some(String::from_utf8_lossy(&s.ucSSID[..s.uSSIDLength as usize]).to_string());
                    WlanFreeMemory(data);
                    break;
                }
            }
            WlanFreeMemory(list.cast());
        }
        WlanCloseHandle(handle, None);
        ssid
    }
}

// ---------- Brightness (monitors that accept DDC/CI) ----------

fn with_monitor<R>(f: impl FnOnce(windows::Win32::Foundation::HANDLE) -> R) -> Option<R> {
    use windows::Win32::Devices::Display::*;
    use windows::Win32::Graphics::Gdi::{MonitorFromPoint, MONITOR_DEFAULTTOPRIMARY};
    unsafe {
        let mon = MonitorFromPoint(windows::Win32::Foundation::POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY);
        let mut n = 0u32;
        GetNumberOfPhysicalMonitorsFromHMONITOR(mon, &mut n).ok()?;
        if n == 0 { return None; }
        let mut list = vec![PHYSICAL_MONITOR::default(); n as usize];
        GetPhysicalMonitorsFromHMONITOR(mon, &mut list).ok()?;
        let r = f(list[0].hPhysicalMonitor);
        let _ = DestroyPhysicalMonitors(&list);
        Some(r)
    }
}

/// The primary screen's brightness, 0 to 100, or None when it does not accept DDC/CI.
pub fn brightness() -> Option<u32> {
    use windows::Win32::Devices::Display::GetMonitorBrightness;
    with_monitor(|h| {
        let (mut min, mut cur, mut max) = (0u32, 0u32, 0u32);
        unsafe { if GetMonitorBrightness(h, &mut min, &mut cur, &mut max) == 0 || max <= min { return None; } }
        Some((cur - min) * 100 / (max - min))
    }).flatten()
}

pub fn set_brightness(level: u32) {
    use windows::Win32::Devices::Display::{GetMonitorBrightness, SetMonitorBrightness};
    with_monitor(|h| unsafe {
        let (mut min, mut cur, mut max) = (0u32, 0u32, 0u32);
        if GetMonitorBrightness(h, &mut min, &mut cur, &mut max) != 0 && max > min {
            SetMonitorBrightness(h, min + (max - min) * level.min(100) / 100);
        }
    });
}

// ---------- Microphone ----------

fn microphone_endpoint() -> Option<windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume> {
    use windows::Win32::Media::Audio::*;
    use windows::Win32::System::Com::*;
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let e: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
        e.GetDefaultAudioEndpoint(eCapture, eCommunications).ok()?.Activate(CLSCTX_ALL, None).ok()
    }
}

/// Whether the default microphone is muted, or None without a microphone.
pub fn microphone_muted() -> Option<bool> {
    unsafe { microphone_endpoint()?.GetMute().ok().map(|b| b.as_bool()) }
}

pub fn set_microphone_muted(muted: bool) {
    if let Some(ep) = microphone_endpoint() { unsafe { let _ = ep.SetMute(muted, std::ptr::null()); } }
}

// ---------- Device batteries ----------

/// Battery levels Windows knows for connected devices, such as Bluetooth headphones and mice.
pub fn device_batteries() -> Vec<Value> {
    use windows::Win32::Devices::DeviceAndDriverInstallation::*;
    use windows::Win32::Devices::Properties::*;
    use windows::Win32::Foundation::DEVPROPKEY;
    const BATTERY: DEVPROPKEY = DEVPROPKEY { fmtid: GUID::from_u128(0x104ea319_6ee2_4701_bd47_8ddbf425bbe5), pid: 2 };
    let mut out = vec![];
    unsafe {
        let Ok(set) = SetupDiGetClassDevsW(None, PCWSTR::null(), None, DIGCF_PRESENT | DIGCF_ALLCLASSES) else { return out };
        let mut i = 0;
        loop {
            let mut dev = SP_DEVINFO_DATA { cbSize: std::mem::size_of::<SP_DEVINFO_DATA>() as u32, ..Default::default() };
            if SetupDiEnumDeviceInfo(set, i, &mut dev).is_err() { break; }
            i += 1;
            let mut ty = DEVPROPTYPE::default();
            let mut level = [0u8; 1];
            if SetupDiGetDevicePropertyW(set, &dev, &BATTERY, &mut ty, Some(&mut level), None, 0).is_err() { continue; }
            let mut name = [0u8; 512];
            let mut size = 0u32;
            let _ = SetupDiGetDevicePropertyW(set, &dev, &DEVPKEY_Device_FriendlyName, &mut ty, Some(&mut name), Some(&mut size), 0);
            let words: Vec<u16> = name[..size as usize].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
            let label = from_wide(&words);
            if !label.is_empty() && !out.iter().any(|v: &Value| v["name"] == label) {
                out.push(json!({ "name": label, "level": level[0] }));
            }
        }
        let _ = SetupDiDestroyDeviceInfoList(set);
    }
    out
}

// ---------- Recently opened ----------

/// The files you opened last, newest first, from Windows' Recent folder.
pub fn recent_files() -> Vec<Value> {
    let Some(dir) = std::env::var_os("APPDATA").map(|a| std::path::PathBuf::from(a).join(r"Microsoft\Windows\Recent")) else { return vec![] };
    let Ok(entries) = std::fs::read_dir(dir) else { return vec![] };
    let mut files: Vec<(std::time::SystemTime, String)> = entries.flatten().filter_map(|e| {
        let name = e.file_name().to_string_lossy().to_string();
        let name = name.strip_suffix(".lnk")?.to_string();
        // Shortcuts to web pages and app links (ms-screenclip---…) are not files.
        if name.contains("---") || name.starts_with("http") { return None; }
        Some((e.metadata().ok()?.modified().ok()?, name))
    }).collect();
    files.sort_by(|a, b| b.0.cmp(&a.0));
    files.into_iter().take(8).map(|(_, n)| json!(n)).collect()
}

// ---------- Screen time ----------

static SCREEN: Mutex<(i64, Vec<(String, f64)>)> = Mutex::new((0, vec![]));

/// Adds time to the app in front, unless you have been away (no input) for two minutes.
pub fn count_screen_time(app: &str, secs: f64, day: i64) {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    let mut li = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    let idle = unsafe { GetLastInputInfo(&mut li).as_bool() && windows::Win32::System::SystemInformation::GetTickCount().wrapping_sub(li.dwTime) > 120_000 };
    if idle || app.is_empty() { return; }
    let mut s = SCREEN.lock().unwrap();
    if s.0 != day { *s = (day, vec![]); }
    match s.1.iter_mut().find(|(a, _)| a == app) {
        Some(e) => e.1 += secs,
        None => s.1.push((app.to_string(), secs)),
    }
}

pub fn screen_time() -> Value {
    let s = SCREEN.lock().unwrap();
    let mut apps = s.1.clone();
    apps.sort_by(|a, b| b.1.total_cmp(&a.1));
    json!({ "total": apps.iter().map(|a| a.1).sum::<f64>().round(), "apps": apps.iter().take(6).map(|(a, t)| json!({ "name": a, "secs": t.round() })).collect::<Vec<_>>() })
}
