using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;

[assembly: AssemblyTitle("Sh.M LiveDub")]
[assembly: AssemblyDescription("Sh.M LiveDub local engine")]
[assembly: AssemblyCompany("Shayan Monavari")]
[assembly: AssemblyProduct("Sh.M LiveDub")]
[assembly: AssemblyVersion("__VERSION__.0")]
[assembly: AssemblyFileVersion("__VERSION__.0")]

internal static class Program
{
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern int SetCurrentProcessExplicitAppUserModelID(string appID);

    [STAThread]
    private static int Main(string[] args)
    {
        // Give Windows a stable identity for the taskbar, Start menu,
        // notifications and the installed-apps list.
        SetCurrentProcessExplicitAppUserModelID("ShM.LiveDub");
        string here = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
        string node = Path.Combine(here, "node", "node.exe");
        string cli = Path.Combine(here, "runtime", "bin", "livdub-runtime.js");
        if (!File.Exists(node) || !File.Exists(cli))
        {
            MessageBox.Show("Sh.M LiveDub files are missing. Install Sh.M LiveDub again.",
                "Sh.M LiveDub", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
        string arguments = args.Length > 0
            ? "\"" + cli + "\" " + string.Join(" ", args)
            : "\"" + cli + "\" serve --open --quiet";
        var start = new ProcessStartInfo
        {
            FileName = node,
            Arguments = arguments,
            WorkingDirectory = here,
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden
        };
        try { Process.Start(start); return 0; }
        catch (Exception ex)
        {
            MessageBox.Show("Sh.M LiveDub could not start: " + ex.Message,
                "Sh.M LiveDub", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
