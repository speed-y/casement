using System.Collections.Concurrent;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

namespace Casement.Helper;

internal record AppEntry(string Name, string Path, string? Icon);

internal static class Shell
{
    [StructLayout(LayoutKind.Sequential)]
    struct SIZE { public int cx, cy; }

    [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItemImageFactory { [PreserveSig] int GetImage(SIZE size, int flags, out IntPtr hbitmap); }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr bindCtx, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory item);

    [StructLayout(LayoutKind.Sequential)]
    struct BITMAP { public int bmType, bmWidth, bmHeight, bmWidthBytes; public ushort bmPlanes, bmBitsPixel; public IntPtr bmBits; }

    [DllImport("gdi32.dll")] static extern int GetObject(IntPtr h, int size, out BITMAP bmp);

    static readonly ConcurrentDictionary<string, string?> IconCache = new();
    static List<AppEntry>? apps;
    static DateTime appsAt;

    // The icon the shell shows for a file or an app, without the shortcut arrow, as a PNG data URL.
    public static string? IconFor(string parsingName) => IconCache.GetOrAdd(parsingName, p => RunSta(() => LoadIcon(p)));

    static string? LoadIcon(string parsingName)
    {
        try
        {
            var iid = typeof(IShellItemImageFactory).GUID;
            SHCreateItemFromParsingName(parsingName, IntPtr.Zero, ref iid, out var factory);
            // SIIGBF_BIGGERSIZEOK | SIIGBF_ICONONLY
            if (factory.GetImage(new SIZE { cx = 48, cy = 48 }, 0x1 | 0x4, out var hbmp) != 0) return null;
            try
            {
                using var bmp = FromHBitmapWithAlpha(hbmp);
                using var ms = new MemoryStream();
                bmp.Save(ms, ImageFormat.Png);
                return "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
            }
            finally { Native.DeleteObject(hbmp); }
        }
        catch { return null; }
    }

    // Image.FromHbitmap drops transparency, so copy the 32-bit pixels ourselves. Shell bitmaps are bottom-up.
    static Bitmap FromHBitmapWithAlpha(IntPtr hbmp)
    {
        GetObject(hbmp, Marshal.SizeOf<BITMAP>(), out var info);
        if (info.bmBitsPixel != 32 || info.bmBits == IntPtr.Zero) return Image.FromHbitmap(hbmp);
        var bmp = new Bitmap(info.bmWidth, info.bmHeight, PixelFormat.Format32bppPArgb);
        var data = bmp.LockBits(new Rectangle(0, 0, info.bmWidth, info.bmHeight), ImageLockMode.WriteOnly, PixelFormat.Format32bppPArgb);
        var row = new byte[info.bmWidthBytes];
        for (var y = 0; y < info.bmHeight; y++)
        {
            Marshal.Copy(info.bmBits + (info.bmHeight - 1 - y) * info.bmWidthBytes, row, 0, row.Length);
            Marshal.Copy(row, 0, data.Scan0 + y * data.Stride, Math.Min(row.Length, data.Stride));
        }
        bmp.UnlockBits(data);
        return bmp;
    }

    // Every app in the Start menu's "All apps", including Store apps, from the shell's AppsFolder.
    public static Task<List<AppEntry>> ListAppsAsync(bool refresh)
    {
        if (apps != null && !refresh && DateTime.UtcNow - appsAt < TimeSpan.FromMinutes(10)) return Task.FromResult(apps);
        return Task.Run(() =>
        {
            var list = RunSta(() =>
            {
                var result = new List<AppEntry>();
                var shellType = Type.GetTypeFromProgID("Shell.Application")!;
                dynamic shell = Activator.CreateInstance(shellType)!;
                dynamic folder = shell.NameSpace("shell:AppsFolder");
                foreach (dynamic item in folder.Items())
                {
                    string name = item.Name;
                    string path = item.Path;
                    if (string.IsNullOrWhiteSpace(name) || name.Contains("uninstall", StringComparison.OrdinalIgnoreCase)) continue;
                    if (path.StartsWith("http", StringComparison.OrdinalIgnoreCase)) continue;
                    result.Add(new AppEntry(name, path, LoadIcon(@"shell:AppsFolder\" + path)));
                }
                return result;
            });
            apps = list.GroupBy(a => a.Name).Select(g => g.First()).OrderBy(a => a.Name).ToList();
            appsAt = DateTime.UtcNow;
            return apps;
        });
    }

    public static void Launch(string path)
    {
        var target = path.Contains(":\\") || path.StartsWith("ms-") ? path : @"shell:AppsFolder\" + path;
        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("explorer.exe", $"\"{target}\"") { UseShellExecute = false });
    }

    static T RunSta<T>(Func<T> fn)
    {
        if (Thread.CurrentThread.GetApartmentState() == ApartmentState.STA) return fn();
        T result = default!;
        Exception? error = null;
        var t = new Thread(() => { try { result = fn(); } catch (Exception e) { error = e; } });
        t.SetApartmentState(ApartmentState.STA);
        t.Start();
        t.Join();
        if (error != null) throw error;
        return result;
    }
}
