// Built with the Windows .NET Framework compiler by start.bat. No listener or admin rights needed.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Threading;

class DeviceMonitor
{
    [DllImport("kernel32.dll")]
    static extern bool GetSystemTimes(out ulong idle, out ulong kernel, out ulong user);

    [StructLayout(LayoutKind.Sequential)]
    struct Memory
    {
        public uint size, load;
        public ulong total, available, page, freePage, virtualSize, freeVirtual, extended;
    }

    [DllImport("kernel32.dll")]
    static extern bool GlobalMemoryStatusEx(ref Memory memory);

    static ulong prevIdle, prevTotal;
    static double Cpu()
    {
        ulong idle, kernel, user;
        if (!GetSystemTimes(out idle, out kernel, out user)) return -1;
        ulong total = kernel + user;
        double usage = total > prevTotal && prevTotal > 0
            ? 100.0 * (1 - (double)(idle - prevIdle) / (total - prevTotal)) : -1;
        prevIdle = idle;
        prevTotal = total;
        return usage;
    }

    static Dictionary<string, IPv4InterfaceStatistics> previous = new Dictionary<string, IPv4InterfaceStatistics>();
    static Stopwatch elapsed = Stopwatch.StartNew();

    static string lanIPv4 = "";

    // Pick a shareable address independently of the busiest interface. A VPN
    // can carry more traffic than Wi-Fi while not being reachable on the LAN.
    static void SelectAddress(NetworkInterface nic, ref int best, ref string address)
    {
        var props = nic.GetIPProperties();
        foreach (var item in props.UnicastAddresses)
        {
            var ip = item.Address;
            if (ip.AddressFamily != System.Net.Sockets.AddressFamily.InterNetwork ||
                System.Net.IPAddress.IsLoopback(ip)) continue;
            var b = ip.GetAddressBytes();
            bool local = b[0] == 10 || (b[0] == 172 && b[1] >= 16 && b[1] <= 31) ||
                (b[0] == 192 && b[1] == 168);
            if (b[0] == 0 || b[0] >= 224 || (b[0] == 169 && b[1] == 254) ||
                (b[0] == 198 && (b[1] == 18 || b[1] == 19))) continue;
            int rank = local ? 4 : 0;
            foreach (var gateway in props.GatewayAddresses)
            {
                if (gateway.Address.AddressFamily == ip.AddressFamily &&
                    !gateway.Address.Equals(System.Net.IPAddress.Any)) { rank += 8; break; }
            }
            if (nic.NetworkInterfaceType == NetworkInterfaceType.Wireless80211 ||
                nic.NetworkInterfaceType == NetworkInterfaceType.Ethernet) rank++;
            if (rank > best) { best = rank; address = ip.ToString(); }
        }
    }

    // Pick the busiest full-duplex link, avoiding double-counting tunnels and loopback.
    static double Network(out double upload, out double download)
    {
        upload = download = 0;
        int best = -1;
        string address = "";
        double peak = -1, seconds = elapsed.Elapsed.TotalSeconds;
        elapsed.Restart();
        var next = new Dictionary<string, IPv4InterfaceStatistics>();
        foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
        {
            try
            {
                if (nic.OperationalStatus != OperationalStatus.Up || nic.Speed <= 0 ||
                    nic.NetworkInterfaceType == NetworkInterfaceType.Loopback ||
                    nic.NetworkInterfaceType == NetworkInterfaceType.Tunnel) continue;
                SelectAddress(nic, ref best, ref address);
                var now = nic.GetIPv4Statistics();
                next[nic.Id] = now;
                IPv4InterfaceStatistics before;
                if (!previous.TryGetValue(nic.Id, out before) || seconds <= 0) continue;
                double up = (now.BytesSent - before.BytesSent) * 8.0 / seconds;
                double down = (now.BytesReceived - before.BytesReceived) * 8.0 / seconds;
                if (up < 0 || down < 0) continue;
                double load = 100 * Math.Max(up, down) / nic.Speed;
                if (load <= peak) continue;
                peak = load;
                upload = up / 1000000;
                download = down / 1000000;
            }
            catch (NetworkInformationException) { } // An adapter was disconnected.
        }
        lanIPv4 = address;
        previous = next;
        return peak;
    }

    // RelationProcessorCore returns one variable-size entry per physical core,
    // including different core types and multiple sockets.
    [DllImport("kernel32.dll")]
    static extern bool GetLogicalProcessorInformationEx(int relation, IntPtr buffer, ref uint length);

    static int PhysicalCores()
    {
        uint length = 0;
        GetLogicalProcessorInformationEx(0, IntPtr.Zero, ref length);
        if (length == 0) return 0;
        IntPtr buffer = Marshal.AllocHGlobal((int)length);
        try
        {
            if (!GetLogicalProcessorInformationEx(0, buffer, ref length)) return 0;
            int count = 0;
            for (int offset = 0; offset + 8 <= length; count++)
            {
                int size = Marshal.ReadInt32(buffer, offset + 4);
                if (size < 8 || size > length - offset) return 0;
                offset += size;
            }
            return count;
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    static string Sample(int cores)
    {
        var memory = new Memory();
        memory.size = (uint)Marshal.SizeOf(memory);
        if (!GlobalMemoryStatusEx(ref memory)) throw new IOException("Cannot read memory usage");
        double up, down, net = Network(out up, out down);
        const double gib = 1073741824.0;
        return String.Format(CultureInfo.InvariantCulture,
            "{{\"sample\":{0},\"cpu\":{1:0.0},\"cores\":{2},\"ram\":{3:0.0},\"ramUsed\":{4:0.0},\"ramTotal\":{5:0.0}," +
            "\"net\":{6:0.00},\"up\":{7:0.00},\"down\":{8:0.00},\"lanIPv4\":\"{9}\"}}",
            DateTime.UtcNow.Ticks / 10000, Cpu(), cores,
            100.0 * (memory.total - memory.available) / memory.total,
            (memory.total - memory.available) / gib, memory.total / gib,
            net, up, down, lanIPv4);
    }

    static Process FindService(string root)
    {
        string path = Path.Combine(root, "bin", "livecast.exe");
        foreach (var process in Process.GetProcessesByName("livecast"))
        {
            try
            {
                if (String.Equals(process.MainModule.FileName, path, StringComparison.OrdinalIgnoreCase))
                    return process;
            }
            catch (System.ComponentModel.Win32Exception) { }
            catch (InvalidOperationException) { }
            process.Dispose();
        }
        return null;
    }

    static void Main()
    {
        string root = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".."));
        string file = Path.Combine(root, "www", "metrics.json");
        string temp = Path.Combine(root, "tmp", "metrics.tmp");
        bool owner;
        using (var mutex = new Mutex(true, "Local\\LiveAuthCastMetrics_" + root.GetHashCode(), out owner))
        {
            if (!owner) return;
            try
            {
                int cores = PhysicalCores();
                using (var service = FindService(root))
                {
                    if (service == null) return;
                    Sample(cores);
                    while (!service.WaitForExit(2000))
                    {
                        try
                        {
                            File.WriteAllText(temp, Sample(cores));
                            if (File.Exists(file)) File.Replace(temp, file, null);
                            else File.Move(temp, file);
                        }
                        catch (IOException) { } // Reader holding the old file. Retry next sample.
                        catch (NetworkInformationException) { }
                    }
                }
            }
            catch (Exception err) { Console.Error.WriteLine(err.Message); }
            finally
            {
                try { File.Delete(file); File.Delete(temp); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }
    }
}
