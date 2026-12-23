using System.Runtime.InteropServices;

namespace Casement.Helper;

// A low-level keyboard hook that turns a tap of the Windows key into the launcher,
// and Alt+Tab into Casement's switcher. Every other key combination passes through untouched.
internal static class Hooks
{
    const int VK_TAB = 0x09, VK_SHIFT = 0x10, VK_MENU = 0x12, VK_LMENU = 0xA4, VK_RMENU = 0xA5, VK_LWIN = 0x5B, VK_RWIN = 0x5C;
    // An unassigned key code. Pressing it between Win down and up stops the Start menu opening,
    // and between Alt down and up stops the focused app's menu bar activating.
    const ushort VK_NONE = 0xE8;

    static IntPtr hook;
    static readonly Native.LowLevelKeyboardProc Proc = Callback;
    static bool launcherOn, switcherOn;
    static bool winDown, winCombo, altDown, altUsed, switching;

    public static void Configure(bool launcher, bool switcher)
    {
        launcherOn = launcher;
        switcherOn = switcher;
        var want = launcher || switcher;
        if (want && hook == IntPtr.Zero) hook = Native.SetWindowsHookEx(Native.WH_KEYBOARD_LL, Proc, Native.GetModuleHandle(null), 0);
        if (!want) Uninstall();
    }

    public static void Uninstall()
    {
        if (hook != IntPtr.Zero) Native.UnhookWindowsHookEx(hook);
        hook = IntPtr.Zero;
    }

    public static void EndSwitcher() => switching = false;

    static IntPtr Callback(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode < 0) return Native.CallNextHookEx(hook, nCode, wParam, lParam);
        var k = Marshal.PtrToStructure<Native.KBDLLHOOKSTRUCT>(lParam);
        if ((k.flags & Native.LLKHF_INJECTED) != 0) return Native.CallNextHookEx(hook, nCode, wParam, lParam);
        var msg = wParam.ToInt32();
        var down = msg == Native.WM_KEYDOWN || msg == Native.WM_SYSKEYDOWN;
        var vk = (int)k.vkCode;

        if (vk == VK_LWIN || vk == VK_RWIN)
        {
            if (down) { if (!winDown) { winDown = true; winCombo = false; } }
            else
            {
                winDown = false;
                if (launcherOn && !winCombo)
                {
                    Native.SendKeys((VK_NONE, false), (VK_NONE, true), ((ushort)vk, true));
                    Program.Emit("launcher", null);
                    return 1;
                }
            }
            return Native.CallNextHookEx(hook, nCode, wParam, lParam);
        }
        if (winDown && down) winCombo = true;

        if (vk == VK_LMENU || vk == VK_RMENU || vk == VK_MENU)
        {
            if (down) altDown = true;
            else
            {
                altDown = false;
                if (switching) Program.Emit("switcher", new { type = "commit" });
                if (altUsed)
                {
                    switching = false;
                    altUsed = false;
                    Native.SendKeys((VK_NONE, false), (VK_NONE, true), ((ushort)vk, true));
                    return 1;
                }
            }
            return Native.CallNextHookEx(hook, nCode, wParam, lParam);
        }

        if (switcherOn && altDown && vk == VK_TAB)
        {
            if (down)
            {
                var back = (Native.GetAsyncKeyState(VK_SHIFT) & 0x8000) != 0;
                Program.Emit("switcher", switching ? new { type = "move", delta = back ? -1 : 1 } : new { type = "open", delta = back ? -1 : 1 });
                switching = true;
                altUsed = true;
            }
            return 1;
        }

        if (switching && vk != VK_SHIFT && vk != 0xA0 && vk != 0xA1)
        {
            if (down)
            {
                var name = KeyName(vk);
                if (name == "Escape") switching = false;
                if (name != null) Program.Emit("switcher", new { type = "key", key = name });
            }
            return 1;
        }

        return Native.CallNextHookEx(hook, nCode, wParam, lParam);
    }

    static string? KeyName(int vk) => vk switch
    {
        >= 0x41 and <= 0x5A => ((char)(vk + 32)).ToString(),
        >= 0x30 and <= 0x39 => ((char)vk).ToString(),
        0x20 => " ",
        0x08 => "Backspace",
        0x1B => "Escape",
        0x0D => "Enter",
        0x2E => "Delete",
        0x25 => "ArrowLeft",
        0x26 => "ArrowUp",
        0x27 => "ArrowRight",
        0x28 => "ArrowDown",
        _ => null,
    };
}
