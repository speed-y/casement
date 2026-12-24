//! The quick-settings tiles' Wi-Fi and Bluetooth radios.

use windows::Devices::Radios::{Radio, RadioAccessStatus, RadioKind, RadioState};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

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
