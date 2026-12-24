//! Processor, memory, battery, disks, network, uptime, processes and volume.

use serde::Serialize;
use windows::core::HSTRING;
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::Audio::{eMultimedia, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
use windows::Win32::NetworkManagement::IpHelper::{FreeMibTable, GetIfTable2, MIB_IF_TABLE2};
use windows::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};
use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
use windows::Win32::System::ProcessStatus::EnumProcesses;
use windows::Win32::System::SystemInformation::{GetTickCount64, GlobalMemoryStatusEx, MEMORYSTATUSEX};
use windows::Win32::System::Threading::GetSystemTimes;
use windows::Win32::Foundation::FILETIME;

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Disk {
    pub name: String,
    pub used_gb: f64,
    pub total_gb: f64,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    pub cpu: f64,
    pub memory: u32,
    pub memory_used_gb: f64,
    pub battery_present: bool,
    pub battery_percent: u32,
    pub charging: bool,
    pub disks: Vec<Disk>,
    pub net_down: f64,
    pub net_up: f64,
    pub uptime: u64,
    pub processes: u32,
}

#[derive(Default)]
pub struct Sampler {
    idle: u64,
    total: u64,
    rx: u64,
    tx: u64,
    at: Option<std::time::Instant>,
}

fn ft(f: FILETIME) -> u64 {
    ((f.dwHighDateTime as u64) << 32) | f.dwLowDateTime as u64
}

impl Sampler {
    pub fn sample(&mut self) -> Sample {
        let mut s = Sample::default();
        unsafe {
            let (mut idle, mut kernel, mut user) = (FILETIME::default(), FILETIME::default(), FILETIME::default());
            if GetSystemTimes(Some(&mut idle), Some(&mut kernel), Some(&mut user)).is_ok() {
                // Kernel time includes idle time.
                let total = ft(kernel) + ft(user);
                if self.total != 0 && total > self.total {
                    s.cpu = (100.0 * (1.0 - (ft(idle) - self.idle) as f64 / (total - self.total) as f64)).clamp(0.0, 100.0).round();
                }
                self.idle = ft(idle);
                self.total = total;
            }
            let mut mem = MEMORYSTATUSEX { dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
            if GlobalMemoryStatusEx(&mut mem).is_ok() {
                s.memory = mem.dwMemoryLoad;
                s.memory_used_gb = ((mem.ullTotalPhys - mem.ullAvailPhys) as f64 / 1073741824.0 * 10.0).round() / 10.0;
            }
            let mut p = SYSTEM_POWER_STATUS::default();
            if GetSystemPowerStatus(&mut p).is_ok() {
                s.battery_present = p.BatteryFlag & 128 == 0 && p.BatteryFlag != 255;
                s.battery_percent = if s.battery_present { (p.BatteryLifePercent as u32).min(100) } else { 100 };
                s.charging = p.ACLineStatus == 1;
            }
            let drives = GetLogicalDrives();
            for i in 0..26 {
                if drives & (1 << i) == 0 { continue; }
                let root = format!("{}:\\", (b'A' + i as u8) as char);
                if GetDriveTypeW(&HSTRING::from(&root)) != 3 /* DRIVE_FIXED */ { continue; }
                let (mut free, mut total) = (0u64, 0u64);
                if GetDiskFreeSpaceExW(&HSTRING::from(&root), None, Some(&mut total), Some(&mut free)).is_ok() && total > 0 {
                    s.disks.push(Disk { name: root[..2].to_string(), used_gb: ((total - free) as f64 / 1e9).round(), total_gb: (total as f64 / 1e9).round() });
                }
            }
            let mut table: *mut MIB_IF_TABLE2 = std::ptr::null_mut();
            if GetIfTable2(&mut table).is_ok() && !table.is_null() {
                let rows = std::slice::from_raw_parts((*table).Table.as_ptr(), (*table).NumEntries as usize);
                // Count only physical, connected interfaces, so loopback and virtual adapters do not double the figures.
                let (mut rx, mut tx) = (0u64, 0u64);
                for r in rows {
                    if r.InterfaceAndOperStatusFlags._bitfield & 1 != 0 && r.OperStatus.0 == 1 {
                        rx += r.InOctets;
                        tx += r.OutOctets;
                    }
                }
                FreeMibTable(table as *const _);
                let now = std::time::Instant::now();
                if let Some(at) = self.at {
                    let secs = now.duration_since(at).as_secs_f64().max(0.1);
                    s.net_down = rx.saturating_sub(self.rx) as f64 / secs;
                    s.net_up = tx.saturating_sub(self.tx) as f64 / secs;
                }
                self.rx = rx;
                self.tx = tx;
                self.at = Some(now);
            }
            s.uptime = GetTickCount64() / 1000;
            let mut pids = vec![0u32; 4096];
            let mut bytes = 0u32;
            if EnumProcesses(pids.as_mut_ptr(), (pids.len() * 4) as u32, &mut bytes).is_ok() { s.processes = bytes / 4; }
        }
        s
    }
}

fn endpoint() -> Option<IAudioEndpointVolume> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let e: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
        let dev = e.GetDefaultAudioEndpoint(eRender, eMultimedia).ok()?;
        dev.Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None).ok()
    }
}

/// Master volume of the default output device: (level 0..1, muted).
pub fn volume() -> (f64, bool) {
    let Some(ep) = endpoint() else { return (0.0, true) };
    unsafe {
        let level = ep.GetMasterVolumeLevelScalar().unwrap_or(0.0) as f64;
        let muted = ep.GetMute().map(|b| b.as_bool()).unwrap_or(false);
        ((level * 100.0).round() / 100.0, muted)
    }
}

pub fn set_volume(level: Option<f64>, muted: Option<bool>) {
    let Some(ep) = endpoint() else { return };
    unsafe {
        if let Some(l) = level { let _ = ep.SetMasterVolumeLevelScalar(l.clamp(0.0, 1.0) as f32, std::ptr::null()); }
        if let Some(m) = muted { let _ = ep.SetMute(m, std::ptr::null()); }
    }
}
