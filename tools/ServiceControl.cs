using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Threading;

// Short-lived helper for start.bat and stop.bat. No shared console or resident shell.
static class ServiceControl
{
    static readonly string Root = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".."));
    const string Server = @"bin\livecast.exe";
    const string Gateway = @"bin\rtmp_gateway.exe";
    const string Monitor = @"tmp\DeviceMonitor.exe";

    static bool IsRunning(Process process)
    {
        try { return process.Id != 0 && !process.HasExited; }
        catch (InvalidOperationException) { return false; }
        catch (System.ComponentModel.Win32Exception e) { throw new Exception("Cannot inspect PID " + process.Id, e); }
    }

    static bool Matches(Process process, string file)
    {
        if (!IsRunning(process)) return false;
        try
        {
            string actual = Path.GetFullPath(process.MainModule.FileName);
            string expected = Path.GetFullPath(Path.Combine(Root, file));
            return String.Equals(actual, expected, StringComparison.OrdinalIgnoreCase);
        }
        catch (System.ComponentModel.Win32Exception e) { throw new Exception("Cannot inspect PID " + process.Id + " (" + file + ")", e); }
        catch (InvalidOperationException e)
        {
            try { if (process.HasExited) return false; } catch (InvalidOperationException) { }
            throw new Exception("Cannot inspect PID " + process.Id + " (" + file + ")", e);
        }
    }

    static Process Find(string file)
    {
        Process found = null;
        foreach (Process process in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(file)))
        {
            bool keep = false;
            try
            {
                keep = Matches(process, file);
                if (keep && found == null) found = process;
            }
            finally { if (!keep || !Object.ReferenceEquals(found, process)) process.Dispose(); }
        }
        return found;
    }

    static void LaunchMonitor()
    {
        // Shell launch gives the GUI collector an independent lifetime from this helper.
        using (var process = Process.Start(new ProcessStartInfo(Path.Combine(Root, Monitor)) {
            WorkingDirectory = Root, UseShellExecute = true,
            WindowStyle = ProcessWindowStyle.Hidden
        }))
        {
            if (process == null) throw new Exception("Could not start " + Monitor);
        }
    }

    static bool Ready()
    {
        try
        {
            var request = WebRequest.Create("http://127.0.0.1:8080/api/status");
            request.Proxy = null;
            request.Timeout = 750;
            using (var response = request.GetResponse())
            {
                var stream = response.GetResponseStream();
                if (stream != null) stream.ReadTimeout = 750;
                using (var reader = new StreamReader(stream))
            {
                string body = reader.ReadToEnd();
                if (body.IndexOf("\"status\":\"running\"", StringComparison.Ordinal) < 0) return false;
                int start = body.IndexOf("\"gatewayPid\":", StringComparison.Ordinal);
                if (start < 0) return false;
                start += 13;
                int end = start;
                while (end < body.Length && Char.IsDigit(body[end])) end++;
                int pid;
                if (!Int32.TryParse(body.Substring(start, end - start), out pid)) return false;
                using (var gateway = Process.GetProcessById(pid)) return Matches(gateway, Gateway);
                }
            }
        }
        catch (WebException) { return false; }
        catch (IOException) { return false; }
        catch (ArgumentException) { return false; }
        catch (InvalidOperationException) { return false; }
    }

    static void StartMonitor(string compiler)
    {
        using (var running = Find(Monitor)) { if (running != null) return; }
        string source = Path.Combine(Root, @"tools\DeviceMonitor.cs");
        string output = Path.Combine(Root, Monitor);
        if (!File.Exists(source)) throw new FileNotFoundException(source);
        if (File.Exists(output) && File.GetLastWriteTimeUtc(output) >= File.GetLastWriteTimeUtc(source))
        {
            LaunchMonitor();
            return;
        }
        string build = Path.Combine(Root, "tmp", "DeviceMonitor." + Guid.NewGuid().ToString("N") + ".exe");
        try
        {
            var info = new ProcessStartInfo(compiler,
                "/nologo /optimize+ /target:winexe /out:\"" + build + "\" \"" + source + "\"") {
                UseShellExecute = false, WorkingDirectory = Root
            };
            using (var child = Process.Start(info))
            {
                child.WaitForExit();
                if (child.ExitCode != 0) throw new Exception("DeviceMonitor build exited with code " + child.ExitCode);
            }
            if (File.Exists(output)) File.Delete(output);
            File.Move(build, output);
            LaunchMonitor();
        }
        finally { if (File.Exists(build)) File.Delete(build); }
    }

    static int Start(string compiler)
    {
        if (!File.Exists(Path.Combine(Root, Gateway))) throw new FileNotFoundException(Gateway);
        Directory.CreateDirectory(Path.Combine(Root, "logs"));
        Directory.CreateDirectory(Path.Combine(Root, @"www\hls"));
        Process server = null;
        bool created = Find(Server) == null;
        try
        {
            server = Find(Server);
            if (server == null)
            {
                using (var started = Process.Start(new ProcessStartInfo(Path.Combine(Root, Server)) {
                    WorkingDirectory = Root, UseShellExecute = false, CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden
                }))
                {
                    if (started == null) throw new Exception("Could not start the server.");
                    int serverId = started.Id;
                    started.Dispose();
                    // livecast may hand its process to a gateway; retain a lightweight ID handle.
                    try { server = Process.GetProcessById(serverId); }
                    catch (ArgumentException) { throw new Exception("Server exited during startup. Check logs and ports."); }
                }
            }
            var timer = Stopwatch.StartNew();
            while (timer.ElapsedMilliseconds < 12000)
            {
                if (Ready())
                {
                    Console.WriteLine("[LiveAuthCast] Running in background (PID {0}). Use stop.bat to stop.", server.Id);
                    StartMonitor(compiler);
                    return 0;
                }
                Thread.Sleep(200);
            }
            throw new Exception("Server or gateway not ready. Check ports 1935, 8080, 8081 and 18080.");
        }
        catch
        {
            if (created)
            {
                // Roll back only this installation's processes from the failed launch.
                foreach (var file in new[] { Server, Gateway })
                {
                    var processes = Process.GetProcessesByName(Path.GetFileNameWithoutExtension(file));
                    foreach (var p in processes)
                    {
                        try
                        {
                            using (p)
                            {
                                if (!Matches(p, file) || p.HasExited) continue;
                                p.Kill();
                                p.WaitForExit(5000);
                            }
                        }
                        catch (InvalidOperationException) { }
                        catch (System.ComponentModel.Win32Exception) { }
                    }
                }
            }
            throw;
        }
        finally { server.Dispose(); }
    }

    static void Stop()
    {
        // Stop the supervisor first. The monitor normally exits with the server.
        foreach (var file in new[] { Server, Gateway, Monitor })
        {
            foreach (var p in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(file)))
            using (p)
            {
                if (!Matches(p, file)) continue;
                if (file == Monitor && p.WaitForExit(1000)) continue;
                try { if (!p.HasExited) p.Kill(); }
                catch (InvalidOperationException) { continue; }
                catch (System.ComponentModel.Win32Exception e) { throw new Exception("Cannot stop " + file + ": " + e.Message); }
                if (!p.WaitForExit(5000)) throw new Exception("Could not stop " + file);
            }
        }
        Console.WriteLine("[LiveAuthCast] Stopped.");
    }

    static int Main(string[] args)
    {
        try
        {
            using (var mutex = new Mutex(false, @"Local\LiveAuthCastControl_" + Root.ToLowerInvariant().GetHashCode()))
            {
                try
                {
                    if (!mutex.WaitOne(0))
                    {
                        Console.Error.WriteLine("[LiveAuthCast] Another operation is in progress.");
                        return 3;
                    }
                }
                catch (AbandonedMutexException) { }
                try
                {
                    if (args.Length != 2) return 1;
                    if (args[0] == "start")
                    {
                        int result = Start(args[1]);
                        return result == 0 ? 0 : 3;
                    }
                    if (args[0] == "stop") Stop();
                    else return 1;
                }
                finally { mutex.ReleaseMutex(); }
            }
            return 0;
        }
        catch (Exception e)
        {
            Console.Error.WriteLine("[LiveAuthCast] " + e.Message);
            return 1;
        }
    }
}
