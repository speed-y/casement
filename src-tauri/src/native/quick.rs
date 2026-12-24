//! The quick-settings tiles: Wi-Fi and Bluetooth radios, and Night light.

use windows::core::{HSTRING, PCWSTR};
use windows::Devices::Radios::{Radio, RadioAccessStatus, RadioKind, RadioState};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
use windows::Win32::System::Registry::{RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_BINARY, RRF_RT_REG_BINARY};

fn radio(kind: RadioKind) -> Option<Radio> {
    unsafe { let _ = CoInitializeEx(None, COINIT_MULTITHREADED); }
    let radios = Radio::GetRadiosAsync().ok()?.get().ok()?;
    radios.into_iter().find(|r| r.Kind().ok() == Some(kind))
}

/// Whether the radio is on, or None when the PC has no such radio.
pub fn radio_on(wifi: bool) -> Option<bool> {
    let r = radio(if wifi { RadioKind::WiFi } else { RadioKind::Bluetooth })?;
    Some(r.State().ok()? == RadioState::On)
}

pub fn set_radio(wifi: bool, on: bool) {
    let Some(r) = radio(if wifi { RadioKind::WiFi } else { RadioKind::Bluetooth }) else { return };
    let allowed = Radio::RequestAccessAsync().ok().and_then(|a| a.get().ok());
    if allowed != Some(RadioAccessStatus::Allowed) { return; }
    if let Ok(op) = r.SetStateAsync(if on { RadioState::On } else { RadioState::Off }) { let _ = op.get(); }
}

// Windows keeps Night light's on/off switch in this undocumented blob (format seen on Windows 11):
//   43 42 01 00 0A 02 01 00 | 2A 06 <Unix time, varint> | 2A 2B 0E <length> 43 42 01 00
//   [10 00 only when on] D0 0A 02 C6 14 <FILETIME, varint> 00 00 00 00
// Byte 18 is the length, 0x15 when on and 0x13 when off. A PC where Night light was never used holds
// the short form 43 42 01 00 0A 02 01 00 2A 2A 00 00 00, which reads as off.
const NIGHT_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\CloudStore\Store\DefaultAccount\Current\default$windows.data.bluelightreduction.bluelightreductionstate\windows.data.bluelightreduction.bluelightreductionstate";
const HEADER: [u8; 8] = [0x43, 0x42, 0x01, 0x00, 0x0A, 0x02, 0x01, 0x00];

fn varint(mut v: u64) -> Vec<u8> {
    let mut out = vec![];
    loop {
        let b = (v & 0x7f) as u8;
        v >>= 7;
        if v == 0 { out.push(b); return out; }
        out.push(b | 0x80);
    }
}

fn unix_now() -> u64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) }

/// The blob Windows writes for "off", for a PC that has only the never-used short form.
fn off_blob() -> Vec<u8> {
    let mut d = HEADER.to_vec();
    d.extend([0x2A, 0x06]);
    d.extend(varint(unix_now()));
    d.extend([0x2A, 0x2B, 0x0E, 0x13, 0x43, 0x42, 0x01, 0x00, 0xD0, 0x0A, 0x02, 0xC6, 0x14]);
    d.extend(varint((unix_now() + 11_644_473_600) * 10_000_000));
    d.extend([0, 0, 0, 0]);
    d
}

fn night_data() -> Option<Vec<u8>> {
    let (key, name) = (HSTRING::from(NIGHT_KEY), HSTRING::from("Data"));
    let mut len = 0u32;
    unsafe {
        RegGetValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR(name.as_ptr()), RRF_RT_REG_BINARY, None, None, Some(&mut len)).ok().ok()?;
        let mut data = vec![0u8; len as usize];
        RegGetValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR(name.as_ptr()), RRF_RT_REG_BINARY, None, Some(data.as_mut_ptr().cast()), Some(&mut len)).ok().ok()?;
        data.truncate(len as usize);
        if data.starts_with(&HEADER) && data.get(8..10) == Some(&[0x2A, 0x2A]) { return Some(off_blob()); }
        // The full form: header, then the Unix time as a 5-byte varint, then the payload.
        (data.starts_with(&HEADER) && data.len() > 25 && data[8..10] == [0x2A, 0x06] && matches!(data[18], 0x13 | 0x15)).then_some(data)
    }
}

pub fn night_light_on() -> Option<bool> {
    night_data().map(|d| d[18] == 0x15)
}

pub fn set_night_light(on: bool) {
    let Some(mut data) = night_data() else { return };
    if (data[18] == 0x15) == on { return; }
    if on {
        data[18] = 0x15;
        data.splice(23..23, [0x10, 0x00]);
    } else {
        data[18] = 0x13;
        data.drain(23..25);
    }
    // Settings renews both time stamps on every switch: the Unix time after 2A 06, and the FILETIME
    // after D0 0A 02 C6 14.
    let now = varint(unix_now());
    if now.len() == 5 { data[10..15].copy_from_slice(&now); }
    const MARK: [u8; 5] = [0xD0, 0x0A, 0x02, 0xC6, 0x14];
    if let Some(at) = data.windows(5).position(|w| w == MARK).map(|i| i + 5) {
        if let Some(end) = data[at..].iter().position(|b| b & 0x80 == 0).map(|n| at + n + 1) {
            data.splice(at..end, varint((unix_now() + 11_644_473_600) * 10_000_000));
        }
    }
    let (key, name) = (HSTRING::from(NIGHT_KEY), HSTRING::from("Data"));
    unsafe {
        let _ = RegSetKeyValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR(name.as_ptr()), REG_BINARY.0, Some(data.as_ptr().cast()), data.len() as u32);
    }
}
