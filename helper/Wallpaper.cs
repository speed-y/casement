using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;

namespace Casement.Helper;

// Reports the desktop wallpaper as a tiny RGBA image, so the app can pick colours from it.
internal static class Wallpaper
{
    const int W = 96, H = 54;
    static string lastKey = "";
    static System.Threading.Timer? timer;

    public static void Start() => timer = new System.Threading.Timer(_ => Poll(), null, 0, 4000);

    static void Poll()
    {
        try
        {
            var path = CurrentPath();
            var key = path is null ? $"color:{Native.GetSysColor(1)}" : $"{path}:{File.GetLastWriteTimeUtc(path).Ticks}";
            if (key == lastKey) return;
            lastKey = key;
            Program.Emit("wallpaper", Read());
        }
        catch (Exception ex) { Program.Log($"wallpaper: {ex.Message}"); }
    }

    static string? CurrentPath()
    {
        var sb = new StringBuilder(1024);
        Native.SystemParametersInfo(0x73 /* SPI_GETDESKWALLPAPER */, (uint)sb.Capacity, sb, 0);
        var path = sb.ToString();
        if (File.Exists(path)) return path;
        var transcoded = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), @"Microsoft\Windows\Themes\TranscodedWallpaper");
        return File.Exists(transcoded) ? transcoded : null;
    }

    public static object Read()
    {
        using var small = new Bitmap(W, H, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(small))
        {
            var path = CurrentPath();
            if (path is null)
            {
                var c = Native.GetSysColor(1); // COLOR_DESKTOP, as 0x00BBGGRR
                g.Clear(Color.FromArgb((int)(c & 0xFF), (int)((c >> 8) & 0xFF), (int)((c >> 16) & 0xFF)));
            }
            else
            {
                using var src = Image.FromStream(new MemoryStream(File.ReadAllBytes(path)));
                g.InterpolationMode = InterpolationMode.HighQualityBilinear;
                g.DrawImage(src, 0, 0, W, H);
            }
        }
        var data = small.LockBits(new Rectangle(0, 0, W, H), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        var bgra = new byte[W * H * 4];
        for (var y = 0; y < H; y++) Marshal.Copy(data.Scan0 + y * data.Stride, bgra, y * W * 4, W * 4);
        small.UnlockBits(data);
        for (var i = 0; i < bgra.Length; i += 4) (bgra[i], bgra[i + 2]) = (bgra[i + 2], bgra[i]);
        return new { width = W, height = H, rgba = Convert.ToBase64String(bgra) };
    }
}
