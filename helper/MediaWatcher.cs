using Windows.Media.Control;
using Windows.Storage.Streams;

namespace Casement.Helper;

// Follows whatever Windows' media controls follow: Spotify, browsers and any app that reports what it plays.
internal static class MediaWatcher
{
    static GlobalSystemMediaTransportControlsSessionManager? manager;
    static GlobalSystemMediaTransportControlsSession? session;
    static string lastTrack = "";
    static string? lastCover;
    static System.Threading.Timer? timer;

    public static async Task StartAsync()
    {
        try
        {
            manager = await GlobalSystemMediaTransportControlsSessionManager.RequestAsync();
            manager.CurrentSessionChanged += (_, _) => Attach();
            Attach();
            // Some players do not raise change events, so check again every few seconds as well.
            timer = new System.Threading.Timer(_ => _ = PublishAsync(), null, 3000, 3000);
        }
        catch (Exception ex) { Program.Log($"media: {ex.Message}"); }
    }

    static void Attach()
    {
        session = manager?.GetCurrentSession();
        if (session != null)
        {
            session.MediaPropertiesChanged += (_, _) => _ = PublishAsync();
            session.PlaybackInfoChanged += (_, _) => _ = PublishAsync();
            session.TimelinePropertiesChanged += (_, _) => _ = PublishAsync();
        }
        _ = PublishAsync();
    }

    static async Task PublishAsync()
    {
        try
        {
            var s = session;
            if (s == null) { Program.Emit("media", null); return; }
            var props = await s.TryGetMediaPropertiesAsync();
            if (props == null || string.IsNullOrEmpty(props.Title)) { Program.Emit("media", null); return; }
            var track = $"{props.Artist}\u0001{props.Title}";
            if (track != lastTrack)
            {
                lastTrack = track;
                lastCover = await ReadCover(props.Thumbnail);
            }
            var timeline = s.GetTimelineProperties();
            var playback = s.GetPlaybackInfo();
            var playing = playback?.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
            // Windows reports the position as of LastUpdatedTime; move it on to now while playing.
            var position = timeline.Position.TotalSeconds;
            if (playing) position += (DateTimeOffset.Now - timeline.LastUpdatedTime).TotalSeconds;
            Program.Emit("media", new
            {
                app = AppName(s.SourceAppUserModelId),
                title = props.Title,
                artist = props.Artist,
                album = props.AlbumTitle,
                playing,
                cover = lastCover,
                position = Math.Max(0, position),
                duration = (timeline.EndTime - timeline.StartTime).TotalSeconds,
            });
        }
        catch (Exception ex) { Program.Log($"media: {ex.Message}"); }
    }

    static string AppName(string aumid)
    {
        // "Spotify.exe", "SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify" and "MSEdge" all become a short name.
        var name = aumid.Contains('!') ? aumid[(aumid.IndexOf('!') + 1)..] : aumid;
        if (name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) name = name[..^4];
        var dot = name.LastIndexOf('.');
        return dot >= 0 && dot < name.Length - 1 ? name[(dot + 1)..] : name;
    }

    static async Task<string?> ReadCover(IRandomAccessStreamReference? thumb)
    {
        if (thumb == null) return null;
        try
        {
            using var stream = await thumb.OpenReadAsync();
            if (stream.Size == 0 || stream.Size > 4_000_000) return null;
            using var reader = new DataReader(stream);
            await reader.LoadAsync((uint)stream.Size);
            var bytes = new byte[stream.Size];
            reader.ReadBytes(bytes);
            var type = string.IsNullOrEmpty(stream.ContentType) ? "image/png" : stream.ContentType;
            return $"data:{type};base64,{Convert.ToBase64String(bytes)}";
        }
        catch { return null; }
    }

    public static async Task Control(string action)
    {
        var s = session;
        if (s == null) return;
        _ = action switch
        {
            "toggle" => await s.TryTogglePlayPauseAsync(),
            "next" => await s.TrySkipNextAsync(),
            "previous" => await s.TrySkipPreviousAsync(),
            _ => false,
        };
    }
}
