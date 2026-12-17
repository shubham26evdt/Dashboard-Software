// TallyDashboard-Setup.exe: a small program with the whole installer packed inside it.
// It unpacks to a temporary folder, runs Install.bat there (which asks the questions and sets everything
// up), then cleans up. It is built by `npm run installer` with the C# compiler that ships with Windows.

using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;

internal static class Program
{
    private static int Main()
    {
        // Which package is inside. The dashboard's setup has no package.txt; the Tally Connector's says
        // "TallyConnector-Setup|Tally Connector - Setup" (folder inside the zip | window title).
        string folder = "TallyDashboard-Setup";
        string title = "Tally Dashboard - Setup";
        using (Stream info = Assembly.GetExecutingAssembly().GetManifestResourceStream("package.txt"))
        {
            if (info != null)
            {
                string[] parts = new StreamReader(info).ReadToEnd().Trim().Split('|');
                if (parts.Length == 2) { folder = parts[0].Trim(); title = parts[1].Trim(); }
            }
        }

        Console.Title = title;
        string work = Path.Combine(Path.GetTempPath(), folder.Replace("-", "") + "-" + Guid.NewGuid().ToString("N").Substring(0, 8));
        try
        {
            Console.WriteLine();
            Console.WriteLine("  Unpacking the setup, please wait...");
            Directory.CreateDirectory(work);

            string zip = Path.Combine(work, "payload.zip");
            using (Stream payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
            using (FileStream file = File.Create(zip))
            {
                payload.CopyTo(file);
            }
            Unpack(zip, work);
            File.Delete(zip);

            string bat = Path.Combine(work, folder, "Install.bat");
            if (!File.Exists(bat))
            {
                Console.WriteLine("  The setup file looks damaged (Install.bat is missing). Please download it again.");
                Console.WriteLine("  Press Enter to close.");
                Console.ReadLine();
                return 1;
            }

            ProcessStartInfo start = new ProcessStartInfo("cmd.exe", "/c \"\"" + bat + "\"\"");
            start.UseShellExecute = false;
            start.WorkingDirectory = Path.GetDirectoryName(bat);
            using (Process install = Process.Start(start))
            {
                install.WaitForExit();
                return install.ExitCode;
            }
        }
        catch (Exception error)
        {
            Console.WriteLine();
            Console.WriteLine("  Setup could not start: " + error.Message);
            Console.WriteLine("  Press Enter to close.");
            Console.ReadLine();
            return 1;
        }
        finally
        {
            try { Directory.Delete(work, true); } catch (Exception) { /* a file may still be in use; Windows clears the temp folder later */ }
        }
    }

    // Windows 10 and 11 have tar.exe, which copes with long paths. Anything older falls back to .NET.
    private static void Unpack(string zip, string folder)
    {
        try
        {
            string tar = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "tar.exe");
            if (File.Exists(tar))
            {
                ProcessStartInfo start = new ProcessStartInfo(tar, "-xf \"" + zip + "\" -C \"" + folder + "\"");
                start.UseShellExecute = false;
                start.CreateNoWindow = true;
                using (Process p = Process.Start(start))
                {
                    p.WaitForExit();
                    if (p.ExitCode == 0) return;
                }
            }
        }
        catch (Exception) { /* use the fallback */ }
        ZipFile.ExtractToDirectory(zip, folder);
    }
}
