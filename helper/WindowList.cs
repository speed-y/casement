using System.Drawing.Drawing2D;
using System.Drawing.Imaging;

namespace Casement.Helper;

internal record WindowItem(string Hwnd, string Title, string Exe, string? Icon, bool Active, bool Minimized);

// Lists the windows Windows' own taskbar would show, and reports when the list changes.
internal static class WindowList
{
    static string last = "";
    static System.Threading.Timer? timer;

    public static void Start() => timer = new System.Threading.Timer(_ => Poll(), null, 0, 700);

    static void Poll()
    {
        try
        {
            var list = Enumerate();
            var key = string.Join("|", list.Select(w => $"{w.Hwnd}:{w.Title}:{w.Active}:{w.Minimized}"));
            if (key == last) return;
            last = key;
            Program.Emit("windows", list);
        }
        catch (Exception ex) { Program.Log($"windows: {ex.Message}"); }
    }

    public static List<WindowItem> Enumerate()
    {
        var fg = Native.GetForegroundWindow();
        var items = new List<WindowItem>();
        Native.EnumWindows((h, _) =>
        {
            if (!IsTaskbarWindow(h)) return true;
            Native.GetWindowThreadProcessId(h, out var pid);
            if (pid == Program.OwnerPid || pid == Environment.ProcessId) return true;
            var path = Native.ProcessPath(pid);
            items.Add(new WindowItem(
                ((ulong)h.ToInt64()).ToString(),
                Native.Title(h),
                ExeName(path),
                path.Length > 0 ? Shell.IconFor(path) : null,
                h == fg,
                Native.IsIconic(h)));
            return true;
        }, IntPtr.Zero);
        return items;
    }

    static bool IsTaskbarWindow(IntPtr h)
    {
        if (!Native.IsWindowVisible(h) || Native.GetWindowTextLength(h) == 0) return false;
        if (Native.GetWindow(h, Native.GW_OWNER) != IntPtr.Zero) return false;
        var ex = Native.ExStyle(h);
        if ((ex & Native.WS_EX_TOOLWINDOW) != 0 && (ex & Native.WS_EX_APPWINDOW) == 0) return false;
        if ((ex & Native.WS_EX_NOACTIVATE) != 0 && (ex & Native.WS_EX_APPWINDOW) == 0) return false;
        return !Native.IsCloaked(h);
    }

    static string ExeName(string path)
    {
        if (path.Length == 0) return "";
        try
        {
            var info = System.Diagnostics.FileVersionInfo.GetVersionInfo(path);
            if (!string.IsNullOrWhiteSpace(info.FileDescription)) return info.FileDescription!;
        }
        catch { }
        return Path.GetFileNameWithoutExtension(path);
    }

    public static void Focus(IntPtr h)
    {
        if (!Native.IsWindow(h)) return;
        if (Native.IsIconic(h)) Native.ShowWindow(h, Native.SW_RESTORE);
        var fg = Native.GetForegroundWindow();
        var fgThread = Native.GetWindowThreadProcessId(fg, out _);
        var me = Native.GetCurrentThreadId();
        // Windows only lets the foreground's thread hand over focus, so borrow its input state briefly.
        var attached = fgThread != me && Native.AttachThreadInput(me, fgThread, true);
        Native.SetForegroundWindow(h);
        Native.BringWindowToTop(h);
        if (attached) Native.AttachThreadInput(me, fgThread, false);
        if (Native.GetForegroundWindow() != h) Native.SwitchToThisWindow(h, true);
    }

    // A picture of the window as it looks now, at most 480 pixels wide, as a PNG data URL.
    public static string? Thumbnail(IntPtr h)
    {
        if (!Native.IsWindow(h) || Native.IsIconic(h)) return null;
        if (!Native.GetWindowRect(h, out var r)) return null;
        int w = r.Right - r.Left, ht = r.Bottom - r.Top;
        if (w <= 0 || ht <= 0) return null;
        using var full = new Bitmap(w, ht, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(full))
        {
            var hdc = g.GetHdc();
            var ok = Native.PrintWindow(h, hdc, Native.PW_RENDERFULLCONTENT);
            g.ReleaseHdc(hdc);
            if (!ok) return null;
        }
        var scale = Math.Min(1.0, 480.0 / w);
        using var small = new Bitmap(Math.Max(1, (int)(w * scale)), Math.Max(1, (int)(ht * scale)));
        using (var g = Graphics.FromImage(small))
        {
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.DrawImage(full, 0, 0, small.Width, small.Height);
        }
        using var ms = new MemoryStream();
        small.Save(ms, ImageFormat.Jpeg);
        return "data:image/jpeg;base64," + Convert.ToBase64String(ms.ToArray());
    }
}
