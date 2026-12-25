using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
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
    private readonly Label status = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter,
        Font = new Font("Segoe UI", 15) };
    private readonly Button recovery = new Button { Dock = DockStyle.Bottom, Height = 42, FlatStyle = FlatStyle.Flat,
        Text = "Настройки OpenRouter (.env)", Visible = false };
    private Process backend;
    private Uri localOrigin;
    private bool working;
    private bool transferring;
    private bool closing;
    private bool darkTheme;
    private string ThemeFile { get { return Path.Combine(dataDirectory, "theme.txt"); } }

    internal DesktopWindow()
    {
        Text = "Reglatrix";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(1320, 850);
        MinimumSize = new Size(790, 560);
        AutoScaleMode = AutoScaleMode.Dpi;
        recovery.Click += OpenSettings;
        Controls.Add(browser);
        Controls.Add(status);
        Controls.Add(recovery);
        status.Text = "Запускается Reglatrix…";
        browser.Visible = false;
        Shown += async delegate
        {
            try { darkTheme = File.ReadAllText(ThemeFile) == "lilac"; }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            ApplyChrome(darkTheme);
            await OpenWorkspace();
        };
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
        recovery.Visible = false;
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
                core.WebMessageReceived += DesktopMessageReceived;
                await core.AddScriptToExecuteOnDocumentCreatedAsync("window.__reglatrixDesktop = true;");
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
            browser.Source = new UriBuilder(localOrigin) { Query = "desktop-theme=" + (darkTheme ? "lilac" : "light") }.Uri;
        }
        catch (Exception error)
        {
            if (closing) return;
            StopBackend();
            status.Text = "Не удалось запустить Reglatrix.\r\n" + error.Message;
            recovery.Visible = true;
        }
        finally
        {
            working = false;
        }
    }

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    private void ApplyChrome(bool dark)
    {
        var background = dark ? Color.FromArgb(21, 27, 45) : Color.FromArgb(243, 241, 250);
        var foreground = dark ? Color.FromArgb(243, 241, 255) : Color.FromArgb(36, 35, 55);
        BackColor = status.BackColor = recovery.BackColor = browser.DefaultBackgroundColor = background;
        status.ForeColor = recovery.ForeColor = foreground;
        int mode = dark ? 1 : 0;
        if (DwmSetWindowAttribute(Handle, 20, ref mode, sizeof(int)) != 0)
            DwmSetWindowAttribute(Handle, 19, ref mode, sizeof(int));
        int caption = ColorTranslator.ToWin32(background), text = ColorTranslator.ToWin32(foreground);
        DwmSetWindowAttribute(Handle, 35, ref caption, sizeof(int));
        DwmSetWindowAttribute(Handle, 36, ref text, sizeof(int));
    }

    private void DesktopMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs args)
    {
        Uri source;
        if (!Uri.TryCreate(args.Source, UriKind.Absolute, out source) || !OnLocalOrigin(source)) return;
        string command;
        try { command = args.TryGetWebMessageAsString(); }
        catch (ArgumentException) { return; }
        if (command == "theme:light" || command == "theme:lilac")
        {
            bool dark = command == "theme:lilac";
            if (darkTheme == dark) return;
            darkTheme = dark;
            ApplyChrome(dark);
            try { File.WriteAllText(ThemeFile, dark ? "lilac" : "light"); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            return;
        }
        if (working || closing) return;
        switch (command)
        {
            case "desktop:settings": OpenSettings(this, EventArgs.Empty); break;
            case "desktop:folder": ShellOpen(dataDirectory); break;
            case "desktop:import": ImportLegacy(this, EventArgs.Empty); break;
            case "desktop:restart": Restart(this, EventArgs.Empty); break;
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
