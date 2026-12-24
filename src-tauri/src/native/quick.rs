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

// Windows keeps Night light's on/off switch in this undocumented blob. Byte 18 is 0x15 when it is on,
// 0x13 when off, and "on" carries two extra bytes (0x10 0x00) at offset 23. Bumping the timestamp in
// bytes 10..15 makes Windows notice the change.
const NIGHT_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\CloudStore\Store\DefaultAccount\Current\default$windows.data.bluelightreduction.bluelightreductionstate\windows.data.bluelightreduction.bluelightreductionstate";

fn night_data() -> Option<Vec<u8>> {
    let (key, name) = (HSTRING::from(NIGHT_KEY), HSTRING::from("Data"));
    let mut len = 0u32;
    unsafe {
        RegGetValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR(name.as_ptr()), RRF_RT_REG_BINARY, None, None, Some(&mut len)).ok().ok()?;
        let mut data = vec![0u8; len as usize];
        RegGetValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR(name.as_ptr()), RRF_RT_REG_BINARY, None, Some(data.as_mut_ptr().cast()), Some(&mut len)).ok().ok()?;
        data.truncate(len as usize);
        (data.len() > 25).then_some(data)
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
    if let Some(b) = data[10..15].iter_mut().find(|b| **b != 0xff) { *b += 1; }
    let (key, name) = (HSTRING::from(NIGHT_KEY), HSTRING::from("Data"));
    unsafe {
        let _ = RegSetKeyValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR(name.as_ptr()), REG_BINARY.0, Some(data.as_ptr().cast()), data.len() as u32);
    }
}
