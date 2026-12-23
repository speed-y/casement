namespace Casement.Helper;

// Processor, memory and battery, every two seconds.
internal static class SystemStats
{
    static ulong lastIdle, lastTotal;
    static System.Threading.Timer? timer;

    public static void Start() => timer = new System.Threading.Timer(_ => Poll(), null, 0, 2000);

    static void Poll()
    {
        try
        {
            double cpu = 0;
            if (Native.GetSystemTimes(out var idle, out var kernel, out var user))
            {
                var total = kernel.Value + user.Value; // kernel time includes idle time
                if (lastTotal != 0 && total > lastTotal)
                    cpu = 100.0 * (1 - (double)(idle.Value - lastIdle) / (total - lastTotal));
                lastIdle = idle.Value;
                lastTotal = total;
            }
            var mem = new Native.MEMORYSTATUSEX { dwLength = (uint)System.Runtime.InteropServices.Marshal.SizeOf<Native.MEMORYSTATUSEX>() };
            Native.GlobalMemoryStatusEx(ref mem);
            Native.GetSystemPowerStatus(out var power);
            var present = (power.BatteryFlag & 128) == 0 && power.BatteryFlag != 255;
            Program.Emit("system", new
            {
                cpu = Math.Round(Math.Clamp(cpu, 0, 100)),
                memory = (int)mem.dwMemoryLoad,
                memoryUsedGB = Math.Round((mem.ullTotalPhys - mem.ullAvailPhys) / 1073741824.0, 1),
                battery = new { present, percent = present ? Math.Min((int)power.BatteryLifePercent, 100) : 100, charging = power.ACLineStatus == 1 },
                volume = Audio.Get(),
            });
        }
        catch (Exception ex) { Program.Log($"system: {ex.Message}"); }
    }
}
