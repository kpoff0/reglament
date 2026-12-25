using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("Reglatrix")]
[assembly: AssemblyProduct("Reglatrix")]

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        bool exclusive;
        using (var mutex = new Mutex(true, ProfileMutex(), out exclusive))
        {
            if (!exclusive)
            {
                MessageBox.Show("Окно Reglatrix уже открыто.", "Reglatrix", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            Application.Run(new DesktopWindow());
        }
    }

    private static string ProfileMutex()
    {
        const string prefix = @"Local\Reglatrix.Desktop";
        string profile = Environment.GetEnvironmentVariable("REGLATRIX_DESKTOP_DATA_DIR");
        string defaultProfile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Reglatrix");
        if (String.IsNullOrWhiteSpace(profile)) return prefix;
        string fullPath = Path.GetFullPath(profile).TrimEnd(Path.DirectorySeparatorChar);
        if (String.Equals(fullPath, defaultProfile, StringComparison.OrdinalIgnoreCase)) return prefix;
        using (var hash = SHA256.Create())
        {
            return prefix + "." + Convert.ToBase64String(hash.ComputeHash(Encoding.UTF8.GetBytes(fullPath.ToUpperInvariant())))
                .Replace('/', '_').Replace('+', '-').TrimEnd('=');
        }
    }
}

internal sealed class DesktopWindow : Form
{
    private readonly string appDirectory = AppDomain.CurrentDomain.BaseDirectory;
    private readonly string dataDirectory = Environment.GetEnvironmentVariable("REGLATRIX_DESKTOP_DATA_DIR") ??
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Reglatrix");
    private readonly WebView2 browser = new WebView2 { Dock = DockStyle.Fill };
    private readonly ToolStripMenuItem dataMenu = new ToolStripMenuItem("Данные");
    private readonly Label status = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter,
        Font = new Font("Segoe UI", 15), ForeColor = Color.FromArgb(78, 54, 117), BackColor = Color.FromArgb(249, 246, 253) };
    private Process backend;
    private Uri localOrigin;
    private bool working;
    private bool transferring;
    private bool closing;

    internal DesktopWindow()
    {
        Text = "Reglatrix";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(1320, 850);
        MinimumSize = new Size(790, 560);
        AutoScaleMode = AutoScaleMode.Dpi;
        var menu = new MenuStrip { Font = new Font("Segoe UI", 10), BackColor = Color.FromArgb(249, 246, 253) };
        dataMenu.DropDownItems.Add("Настройки OpenRouter (.env)", null, OpenSettings);
        dataMenu.DropDownItems.Add("Открыть папку данных", null, delegate { ShellOpen(dataDirectory); });
        dataMenu.DropDownItems.Add(new ToolStripSeparator());
        dataMenu.DropDownItems.Add("Перенести данные из прежней копии…", null, ImportLegacy);
        dataMenu.DropDownItems.Add("Перезапустить приложение", null, Restart);
        menu.Items.Add(dataMenu);
        MainMenuStrip = menu;
        Controls.Add(browser);
        Controls.Add(status);
        Controls.Add(menu);
        status.Text = "Запускается Reglatrix…";
        dataMenu.Enabled = false;
        browser.Visible = false;
        Shown += async delegate { await OpenWorkspace(); };
        FormClosing += ClosingWindow;
    }

    private Process Launch(string arguments)
    {
        var info = new ProcessStartInfo(Path.Combine(appDirectory, "python", "python.exe"), arguments)
        {
            WorkingDirectory = appDirectory,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8
        };
        info.EnvironmentVariables["PYTHONUTF8"] = "1";
        var process = Process.Start(info);
        process.ErrorDataReceived += delegate { };
        process.BeginErrorReadLine();
        return process;
    }

    private async Task OpenWorkspace()
    {
        working = true;
        dataMenu.Enabled = false;
        status.Visible = true;
        browser.Visible = false;
        status.Text = "Запускается Reglatrix…\r\nПри первом запуске подготавливается база данных.";
        try
        {
            Directory.CreateDirectory(dataDirectory);
            if (browser.CoreWebView2 == null)
            {
                var environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(dataDirectory, "webview"));
                await browser.EnsureCoreWebView2Async(environment);
                var core = browser.CoreWebView2;
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.NavigationStarting += NavigationStarting;
                core.NewWindowRequested += NewWindowRequested;
            }
            if (closing) return;
            backend = Launch("runtime.py");
            var readiness = backend.StandardOutput.ReadLineAsync();
            if (await Task.WhenAny(readiness, Task.Delay(150000)) != readiness)
                throw new InvalidOperationException("Локальная служба не ответила вовремя.");
            string answer = await readiness;
            if (closing) return;
            Uri location;
            if (answer == null || !answer.StartsWith("READY ", StringComparison.Ordinal) ||
                !Uri.TryCreate(answer.Substring(6), UriKind.Absolute, out location) ||
                location.Host != "127.0.0.1" || location.Scheme != "http")
                throw new InvalidOperationException(answer != null && answer.StartsWith("ERROR ") ? answer.Substring(6) :
                    "Локальная служба остановилась при запуске. Проверьте startup.log в папке данных.");
            localOrigin = location;
            browser.Visible = true;
            status.Visible = false;
            browser.Source = localOrigin;
        }
        catch (Exception error)
        {
            if (closing) return;
            StopBackend();
            status.Text = "Не удалось запустить Reglatrix.\r\n" + error.Message;
        }
        finally
        {
            working = false;
            if (!closing) dataMenu.Enabled = true;
        }
    }

    private bool OnLocalOrigin(Uri uri)
    {
        return localOrigin != null && uri.Scheme == localOrigin.Scheme && uri.Host == localOrigin.Host && uri.Port == localOrigin.Port;
    }

    private void NavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs args)
    {
        Uri uri;
        if (Uri.TryCreate(args.Uri, UriKind.Absolute, out uri) && OnLocalOrigin(uri)) return;
        args.Cancel = true;
        if (args.IsUserInitiated && uri != null && (uri.Scheme == "https" || uri.Scheme == "http"))
            ShellOpen(uri.AbsoluteUri);
    }

    private void NewWindowRequested(object sender, CoreWebView2NewWindowRequestedEventArgs args)
    {
        args.Handled = true;
        Uri uri;
        if (!args.IsUserInitiated || !Uri.TryCreate(args.Uri, UriKind.Absolute, out uri)) return;
        if (OnLocalOrigin(uri)) browser.Source = uri;
        else if (uri.Scheme == "https" || uri.Scheme == "http") ShellOpen(uri.AbsoluteUri);
    }

    private void ShellOpen(string target)
    {
        try { Process.Start(new ProcessStartInfo(target) { UseShellExecute = true }); }
        catch (Exception error) { MessageBox.Show(this, error.Message, "Reglatrix", MessageBoxButtons.OK, MessageBoxIcon.Warning); }
    }

    private void OpenSettings(object sender, EventArgs args)
    {
        string path = Path.Combine(dataDirectory, ".env");
        try
        {
            if (!File.Exists(path)) File.Copy(Path.Combine(appDirectory, ".env.example"), path);
            Process.Start(new ProcessStartInfo("notepad.exe", "\"" + path + "\"") { UseShellExecute = true });
            MessageBox.Show(this, "Укажите свой OPENROUTER_API_KEY, сохраните файл и выберите «Данные → Перезапустить приложение».",
                "Настройки OpenRouter", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }
        catch (Exception error) { MessageBox.Show(this, error.Message, "Reglatrix", MessageBoxButtons.OK, MessageBoxIcon.Warning); }
    }

    private async void Restart(object sender, EventArgs args)
    {
        if (working) return;
        dataMenu.Enabled = false;
        StopBackend();
        await OpenWorkspace();
    }

    private async void ImportLegacy(object sender, EventArgs args)
    {
        if (working) return;
        string source;
        using (var dialog = new FolderBrowserDialog { Description = "Выберите папку прежней копии Reglatrix.", ShowNewFolderButton = false })
        {
            if (dialog.ShowDialog(this) != DialogResult.OK) return;
            source = dialog.SelectedPath;
        }
        if (MessageBox.Show(this, "Оставьте прежний Reglatrix запущенным. Документы и связанные данные будут скопированы в пустую настольную копию.",
            "Перенос данных", MessageBoxButtons.OKCancel, MessageBoxIcon.Information) != DialogResult.OK) return;
        working = transferring = true;
        dataMenu.Enabled = false;
        browser.Visible = false;
        status.Visible = true;
        status.Text = "Переносится база Reglatrix…";
        try
        {
            StopBackend();
            // A Windows path ending in a slash must not escape the closing command-line quote.
            string folder = Path.GetFullPath(source).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            if (folder.Length == 2 && folder[1] == ':') folder += @"\.";
            using (var copy = Launch("runtime.py migrate \"" + folder + "\""))
            {
                string result = (await copy.StandardOutput.ReadToEndAsync()).Trim();
                copy.WaitForExit();
                if (copy.ExitCode != 0 && result.StartsWith("ERROR ")) result = result.Substring(6);
                if (String.IsNullOrEmpty(result)) result = "Не удалось подтвердить перенос. Подробности в startup.log.";
                MessageBox.Show(this, result, "Перенос данных", MessageBoxButtons.OK,
                    copy.ExitCode == 0 ? MessageBoxIcon.Information : MessageBoxIcon.Warning);
            }
        }
        catch (Exception error) { MessageBox.Show(this, error.Message, "Перенос данных", MessageBoxButtons.OK, MessageBoxIcon.Warning); }
        finally { transferring = false; }
        await OpenWorkspace();
    }

    private void StopBackend()
    {
        if (backend == null) return;
        using (var process = backend)
        {
            backend = null;
            if (process.HasExited) return;
            process.StandardInput.Close();
            if (!process.WaitForExit(26000)) process.Kill();
        }
    }

    private void ClosingWindow(object sender, FormClosingEventArgs args)
    {
        if (transferring && args.CloseReason == CloseReason.UserClosing)
        {
            args.Cancel = true;
            return;
        }
        closing = true;
        StopBackend();
    }
}
