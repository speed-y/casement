using System.Text.Json;
using System.Text.Json.Nodes;

namespace Casement.Helper;

// Talks to the Casement app over stdin and stdout, one JSON object per line.
// Requests:  {"id":1,"cmd":"focus","args":{"hwnd":"123"}}
// Replies:   {"id":1,"ok":true,"result":...}
// Events:    {"event":"windows","data":[...]}
internal static class Program
{
    static readonly object WriteLock = new();
    static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
    public static HostForm Host = null!;
    public static uint OwnerPid;

    [STAThread]
    static void Main(string[] args)
    {
        var ownerArg = Array.IndexOf(args, "--owner-pid");
        if (ownerArg >= 0 && ownerArg + 1 < args.Length) uint.TryParse(args[ownerArg + 1], out OwnerPid);

        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        Host = new HostForm();
        _ = Host.Handle;

        AppDomain.CurrentDomain.ProcessExit += (_, _) => Cleanup();
        AppDomain.CurrentDomain.UnhandledException += (_, e) => { Log($"crash: {e.ExceptionObject}"); Cleanup(); };

        new Thread(ReadLoop) { IsBackground = true, Name = "stdin" }.Start();
        WindowList.Start();
        SystemStats.Start();
        Wallpaper.Start();
        _ = MediaWatcher.StartAsync();

        Application.Run();
        Cleanup();
    }

    static int cleaned;
    static void Cleanup()
    {
        if (Interlocked.Exchange(ref cleaned, 1) == 1) return;
        try { Hooks.Uninstall(); } catch { }
        try { AppBar.Remove(); } catch { }
        try { Taskbar.Restore(); } catch { }
    }

    static void ReadLoop()
    {
        string? line;
        while ((line = Console.In.ReadLine()) != null)
        {
            if (string.IsNullOrWhiteSpace(line)) continue;
            JsonNode? msg;
            try { msg = JsonNode.Parse(line); } catch { continue; }
            var id = msg?["id"]?.GetValue<int>() ?? 0;
            var cmd = msg?["cmd"]?.GetValue<string>() ?? "";
            var args = msg?["args"] as JsonObject ?? new JsonObject();
            _ = Task.Run(async () =>
            {
                try { Reply(id, true, await Commands.Run(cmd, args)); }
                catch (Exception ex) { Reply(id, false, ex.Message); }
            });
        }
        // The app closed our stdin, so it has quit or crashed: put Windows back as it was.
        Host.BeginInvoke(() => { Cleanup(); Application.Exit(); });
    }

    static void Reply(int id, bool ok, object? result) =>
        Write(ok ? new { id, ok, result } : new { id, ok, error = result });

    public static void Emit(string name, object? data) => Write(new { @event = name, data });

    public static void Log(string text) => Emit("log", text);

    static void Write(object o)
    {
        var text = JsonSerializer.Serialize(o, Json);
        lock (WriteLock)
        {
            Console.Out.Write(text);
            Console.Out.Write('\n');
            Console.Out.Flush();
        }
    }

    public static IntPtr Hwnd(JsonObject args, string key = "hwnd") =>
        new((long)ulong.Parse(args[key]!.GetValue<string>()));
}

// An invisible window that owns the message loop, the keyboard hook and the app bar.
internal sealed class HostForm : Form
{
    public HostForm()
    {
        ShowInTaskbar = false;
        FormBorderStyle = FormBorderStyle.None;
        Opacity = 0;
        Size = new Size(1, 1);
        StartPosition = FormStartPosition.Manual;
        Location = new Point(-32000, -32000);
    }

    protected override CreateParams CreateParams
    {
        get
        {
            var cp = base.CreateParams;
            cp.ExStyle |= (int)(Native.WS_EX_TOOLWINDOW | Native.WS_EX_NOACTIVATE);
            return cp;
        }
    }

    protected override void WndProc(ref Message m)
    {
        if (AppBar.HandleMessage(ref m)) return;
        base.WndProc(ref m);
    }
}

internal static class Commands
{
    public static async Task<object?> Run(string cmd, JsonObject a)
    {
        switch (cmd)
        {
            case "focus": WindowList.Focus(Program.Hwnd(a)); return null;
            case "minimize": Native.ShowWindow(Program.Hwnd(a), Native.SW_MINIMIZE); return null;
            case "close": Native.PostMessage(Program.Hwnd(a), Native.WM_CLOSE, IntPtr.Zero, IntPtr.Zero); return null;
            case "thumbs":
                return a["hwnds"]!.AsArray().Select(n => n!.GetValue<string>())
                    .ToDictionary(h => h, h => WindowList.Thumbnail(new IntPtr((long)ulong.Parse(h))));
            case "apps": return await Shell.ListAppsAsync(a["refresh"]?.GetValue<bool>() ?? false);
            case "launch": Shell.Launch(a["path"]!.GetValue<string>()); return null;
            case "media": await MediaWatcher.Control(a["action"]!.GetValue<string>()); return null;
            case "volume":
                if (a["level"] != null) Audio.SetLevel(a["level"]!.GetValue<double>());
                if (a["muted"] != null) Audio.SetMuted(a["muted"]!.GetValue<bool>());
                return Audio.Get();
            case "appbar":
                Program.Host.Invoke(() => AppBar.Set(a["edge"]!.GetValue<string>(), a["height"]!.GetValue<int>()));
                return null;
            case "taskbar":
                if (a["hide"]!.GetValue<bool>()) Taskbar.Hide(); else Taskbar.Restore();
                return null;
            case "hooks":
                Program.Host.Invoke(() => Hooks.Configure(a["launcher"]!.GetValue<bool>(), a["switcher"]!.GetValue<bool>()));
                return null;
            case "switcherEnd": Hooks.EndSwitcher(); return null;
            case "lock": Native.LockWorkStation(); return null;
            case "wallpaper": return Wallpaper.Read();
            case "ping": return "pong";
            default: throw new InvalidOperationException($"unknown command {cmd}");
        }
    }
}
