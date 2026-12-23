namespace Casement.Helper;

// Reserves a strip at the top or bottom of the primary screen, so maximised windows stop at Casement's bar.
internal static class AppBar
{
    const uint ABM_NEW = 0, ABM_REMOVE = 1, ABM_QUERYPOS = 2, ABM_SETPOS = 3, ABM_GETSTATE = 4, ABM_SETSTATE = 10;
    const uint ABE_TOP = 1, ABE_BOTTOM = 3;
    const int ABN_POSCHANGED = 1, ABN_FULLSCREENAPP = 2;
    static readonly uint CallbackMessage = Native.RegisterWindowMessage("CasementAppBar");
    static bool registered;
    static uint edge = ABE_TOP;
    static int height;

    static Native.APPBARDATA Data() => new()
    {
        cbSize = System.Runtime.InteropServices.Marshal.SizeOf<Native.APPBARDATA>(),
        hWnd = Program.Host.Handle,
        uCallbackMessage = CallbackMessage,
    };

    public static void Set(string where, int px)
    {
        edge = where == "bottom" ? ABE_BOTTOM : ABE_TOP;
        height = px;
        if (!registered)
        {
            var d = Data();
            Native.SHAppBarMessage(ABM_NEW, ref d);
            registered = true;
        }
        Place();
    }

    static void Place()
    {
        var screen = Screen.PrimaryScreen!.Bounds;
        var d = Data();
        d.uEdge = edge;
        d.rc = new Native.RECT { Left = screen.Left, Right = screen.Right, Top = screen.Top, Bottom = screen.Bottom };
        if (edge == ABE_TOP) d.rc.Bottom = d.rc.Top + height; else d.rc.Top = d.rc.Bottom - height;
        Native.SHAppBarMessage(ABM_QUERYPOS, ref d);
        if (edge == ABE_TOP) d.rc.Bottom = d.rc.Top + height; else d.rc.Top = d.rc.Bottom - height;
        Native.SHAppBarMessage(ABM_SETPOS, ref d);
    }

    public static void Remove()
    {
        if (!registered) return;
        var d = Data();
        Native.SHAppBarMessage(ABM_REMOVE, ref d);
        registered = false;
    }

    public static bool HandleMessage(ref Message m)
    {
        if (!registered || m.Msg != CallbackMessage) return false;
        var code = m.WParam.ToInt32();
        if (code == ABN_POSCHANGED) Place();
        else if (code == ABN_FULLSCREENAPP) Program.Emit("fullscreen", m.LParam != IntPtr.Zero);
        return true;
    }

    public static uint TaskbarState(IntPtr taskbar)
    {
        var d = Data();
        d.hWnd = taskbar;
        return (uint)Native.SHAppBarMessage(ABM_GETSTATE, ref d);
    }

    public static void SetTaskbarState(IntPtr taskbar, uint state)
    {
        var d = Data();
        d.hWnd = taskbar;
        d.lParam = (IntPtr)state;
        Native.SHAppBarMessage(ABM_SETSTATE, ref d);
    }
}

// Hides Windows' taskbar while Casement runs, and always puts it back as it was.
internal static class Taskbar
{
    const uint ABS_AUTOHIDE = 1;
    static uint? originalState;
    static System.Threading.Timer? keepHidden;

    static IEnumerable<IntPtr> Bars()
    {
        var main = Native.FindWindow("Shell_TrayWnd", null);
        if (main != IntPtr.Zero) yield return main;
        var h = IntPtr.Zero;
        while ((h = Native.FindWindowEx(IntPtr.Zero, h, "Shell_SecondaryTrayWnd", null)) != IntPtr.Zero) yield return h;
    }

    public static void Hide()
    {
        var main = Native.FindWindow("Shell_TrayWnd", null);
        if (main == IntPtr.Zero) return;
        // Auto-hide frees the strip the taskbar reserves; hiding the window stops it sliding back in.
        originalState ??= AppBar.TaskbarState(main);
        AppBar.SetTaskbarState(main, ABS_AUTOHIDE);
        HideNow();
        // Explorer shows the taskbar again after it restarts or the Start menu opens.
        keepHidden ??= new System.Threading.Timer(_ => HideNow(), null, 1500, 1500);
    }

    static void HideNow()
    {
        foreach (var bar in Bars()) if (Native.IsWindowVisible(bar)) Native.ShowWindow(bar, Native.SW_HIDE);
    }

    public static void Restore()
    {
        keepHidden?.Dispose();
        keepHidden = null;
        foreach (var bar in Bars()) Native.ShowWindow(bar, Native.SW_SHOW);
        var main = Native.FindWindow("Shell_TrayWnd", null);
        if (originalState is uint s && main != IntPtr.Zero) AppBar.SetTaskbarState(main, s);
        originalState = null;
    }
}
