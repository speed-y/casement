//! Follows whatever Windows' media controls follow: Spotify, browsers and any app that reports what it plays.

use base64::Engine;
use serde::Serialize;
use windows::Media::Control::{GlobalSystemMediaTransportControlsSession as Session, GlobalSystemMediaTransportControlsSessionManager as Manager, GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status};
use windows::Storage::Streams::DataReader;

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Media {
    pub app: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub playing: bool,
    pub cover: Option<String>,
    pub position: f64,
    pub duration: f64,
}

pub struct Watcher {
    manager: Option<Manager>,
    track: String,
    cover: Option<String>,
}

impl Watcher {
    pub fn new() -> Self {
        unsafe { let _ = windows::Win32::System::Com::CoInitializeEx(None, windows::Win32::System::Com::COINIT_MULTITHREADED); }
        Watcher { manager: Manager::RequestAsync().and_then(|op| op.get()).ok(), track: String::new(), cover: None }
    }

    fn session(&self) -> Option<Session> {
        self.manager.as_ref()?.GetCurrentSession().ok()
    }

    pub fn read(&mut self) -> Option<Media> {
        let s = self.session()?;
        let props = s.TryGetMediaPropertiesAsync().ok()?.get().ok()?;
        let title = props.Title().ok()?.to_string();
        if title.is_empty() { return None; }
        let artist = props.Artist().map(|a| a.to_string()).unwrap_or_default();
        let track = format!("{artist}\u{1}{title}");
        if track != self.track {
            self.track = track;
            self.cover = props.Thumbnail().ok().and_then(|t| {
                let stream = t.OpenReadAsync().ok()?.get().ok()?;
                let size = stream.Size().ok()?;
                if size == 0 || size > 4_000_000 { return None; }
                let reader = DataReader::CreateDataReader(&stream).ok()?;
                reader.LoadAsync(size as u32).ok()?.get().ok()?;
                let mut bytes = vec![0u8; size as usize];
                reader.ReadBytes(&mut bytes).ok()?;
                let kind = stream.ContentType().map(|c| c.to_string()).unwrap_or_default();
                let kind = if kind.is_empty() { "image/png".to_string() } else { kind };
                Some(format!("data:{kind};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
            });
        }
        let playing = s.GetPlaybackInfo().and_then(|p| p.PlaybackStatus()).map(|st| st == Status::Playing).unwrap_or(false);
        let tl = s.GetTimelineProperties().ok()?;
        let ticks = |t: windows::Foundation::TimeSpan| t.Duration as f64 / 10_000_000.0;
        let mut position = tl.Position().map(ticks).unwrap_or(0.0);
        // Windows reports the position as of LastUpdatedTime; move it on to now while playing.
        if playing {
            if let Ok(updated) = tl.LastUpdatedTime() {
                let now_ticks = (chrono::Utc::now().timestamp_millis() + 11_644_473_600_000) * 10_000;
                position += ((now_ticks - updated.UniversalTime) as f64 / 10_000_000.0).max(0.0);
            }
        }
        let duration = (tl.EndTime().map(ticks).unwrap_or(0.0) - tl.StartTime().map(ticks).unwrap_or(0.0)).max(0.0);
        Some(Media {
            app: app_name(&s.SourceAppUserModelId().map(|a| a.to_string()).unwrap_or_default()),
            title,
            artist,
            album: props.AlbumTitle().map(|a| a.to_string()).unwrap_or_default(),
            playing,
            cover: self.cover.clone(),
            position: if duration > 0.0 { position.min(duration) } else { position },
            duration,
        })
    }

    pub fn control(&self, action: &str) {
        let Some(s) = self.session() else { return };
        let _ = match action {
            "toggle" => s.TryTogglePlayPauseAsync().and_then(|o| o.get()),
            "next" => s.TrySkipNextAsync().and_then(|o| o.get()),
            "previous" => s.TrySkipPreviousAsync().and_then(|o| o.get()),
            _ => return,
        };
    }
}

/// "Spotify.exe", "SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify" and "MSEdge" all become a short name.
fn app_name(aumid: &str) -> String {
    let name = aumid.split_once('!').map(|(_, b)| b).unwrap_or(aumid);
    let name = name.strip_suffix(".exe").unwrap_or(name);
    name.rsplit('.').next().unwrap_or(name).to_string()
}
