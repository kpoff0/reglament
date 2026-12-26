param(
    [Parameter(Mandatory)] [string] $Nsis,
    [Parameter(Mandatory)] [string] $OutputDirectory,
    [Parameter(Mandatory)] [string] $CacheDirectory,
    [ValidatePattern('^\d+\.\d+\.\d+$')] [string] $Version = '1.3.2'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$cache = [IO.Path]::GetFullPath($CacheDirectory)
$output = [IO.Path]::GetFullPath($OutputDirectory)
$work = Join-Path $cache ('package-' + [guid]::NewGuid().ToString('N'))
$payload = Join-Path $work 'files'
$assets = Join-Path $work 'assets'
$null = New-Item -ItemType Directory -Force $output, $cache, $payload, $assets

function Invoke-Checked([string] $Program, [string[]] $Arguments) {
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$(Split-Path -Leaf $Program) exited with code $LASTEXITCODE." }
}

function Get-Distribution([string] $Name, [string] $Uri) {
    $path = Join-Path $cache $Name
    if (-not (Test-Path -LiteralPath $path) -or (Get-Item -LiteralPath $path).Length -eq 0) {
        $temp = "$path.partial"
        Invoke-Checked curl.exe @('--fail','--silent','--show-error','--location','--retry','2',$Uri,'--output',$temp)
        Move-Item -LiteralPath $temp -Destination $path -Force
    }
    return $path
}

function Confirm-Publisher([string] $Path, [string] $Publisher) {
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch $Publisher) {
        throw "Unexpected publisher or invalid signature for $(Split-Path -Leaf $Path)."
    }
}

$uv = Join-Path $cache 'uv.exe'
if (-not (Test-Path -LiteralPath $uv)) {
    $archive = Get-Distribution 'uv.zip' 'https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-pc-windows-msvc.zip'
    Expand-Archive -LiteralPath $archive -DestinationPath $cache -Force
}
$env:UV_PYTHON_INSTALL_DIR = Join-Path $cache 'managed-python'
$env:UV_LINK_MODE = 'copy'
$env:PYTHONUTF8 = '1'
Invoke-Checked $uv @('python','install','3.12.16','--no-bin')
$sourcePython = Join-Path $env:UV_PYTHON_INSTALL_DIR 'cpython-3.12.16-windows-x86_64-none'
$python = Join-Path $payload 'python'
$null = New-Item -ItemType Directory -Force $python
Copy-Item -LiteralPath (Join-Path $sourcePython 'python.exe'), (Join-Path $sourcePython 'python312.dll'), (Join-Path $sourcePython 'python3.dll'), (Join-Path $sourcePython 'vcruntime140.dll'), (Join-Path $sourcePython 'vcruntime140_1.dll'), (Join-Path $sourcePython 'LICENSE.txt'), (Join-Path $sourcePython 'DLLs'), (Join-Path $sourcePython 'Lib') -Destination $python -Recurse
$py = Join-Path $python 'python.exe'
Invoke-Checked $uv @('pip','install','--python',$py,'--target',(Join-Path $python 'Lib\site-packages'),'-r',(Join-Path $root 'backend\requirements.txt'))

$webview = Join-Path $cache 'webview2'
if (-not (Test-Path -LiteralPath (Join-Path $webview 'lib\net462\Microsoft.Web.WebView2.WinForms.dll'))) {
    $archive = Get-Distribution 'webview2.zip' 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4402.50/microsoft.web.webview2.1.0.4402.50.nupkg'
    Expand-Archive -LiteralPath $archive -DestinationPath $webview -Force
}
$webCore = Join-Path $webview 'lib\net462\Microsoft.Web.WebView2.Core.dll'
$webWinForms = Join-Path $webview 'lib\net462\Microsoft.Web.WebView2.WinForms.dll'
Copy-Item -LiteralPath $webCore, $webWinForms, (Join-Path $webview 'runtimes\win-x64\native\WebView2Loader.dll') -Destination $payload
$notices = Join-Path $payload 'licenses'
$null = New-Item -ItemType Directory -Force $notices
Get-ChildItem -LiteralPath $webview -File | Where-Object { $_.Name -match 'license|notice|redist' } | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $notices ('WebView2-' + $_.Name))
}

$bootstrap = Get-Distribution 'MicrosoftEdgeWebview2Setup.exe' 'https://go.microsoft.com/fwlink/p/?LinkId=2124703'
Confirm-Publisher $bootstrap 'Microsoft Corporation'
Copy-Item -LiteralPath $bootstrap -Destination $assets

$pg = Join-Path $cache 'postgres-17.12'
if (-not (Test-Path -LiteralPath (Join-Path $pg 'pgsql\bin\pg_restore.exe'))) {
    $archive = Get-Distribution 'postgres.zip' 'https://get.enterprisedb.com/postgresql/postgresql-17.12-4-windows-x64-binaries.zip'
    $null = New-Item -ItemType Directory -Force $pg
    Invoke-Checked tar.exe @('-xf',$archive,'-C',$pg,'pgsql/bin','pgsql/lib','pgsql/share')
}
$postgres = Join-Path $payload 'postgres'
$null = New-Item -ItemType Directory -Force (Join-Path $postgres 'bin')
foreach ($file in @('postgres.exe','initdb.exe','pg_ctl.exe','pg_dump.exe','pg_restore.exe')) {
    $path = Join-Path $pg "pgsql\bin\$file"
    Confirm-Publisher $path 'EnterpriseDB'
    Copy-Item -LiteralPath $path -Destination (Join-Path $postgres 'bin')
}
Get-ChildItem -LiteralPath (Join-Path $pg 'pgsql\bin') -Filter '*.dll' | Copy-Item -Destination (Join-Path $postgres 'bin')
Copy-Item -LiteralPath (Join-Path $pg 'pgsql\lib'), (Join-Path $pg 'pgsql\share') -Destination $postgres -Recurse
$pgLicense = Get-Distribution 'postgres-license.txt' 'https://raw.githubusercontent.com/postgres/postgres/REL_17_STABLE/COPYRIGHT'
Copy-Item -LiteralPath $pgLicense -Destination (Join-Path $notices 'PostgreSQL.txt')

$icon = Join-Path $PSScriptRoot 'assets\Reglatrix.ico'
$csc = Join-Path $env:windir 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$versionFile = Join-Path $work 'Version.cs'
@"
[assembly: System.Reflection.AssemblyVersion("$Version.0")]
[assembly: System.Reflection.AssemblyFileVersion("$Version.0")]
"@ | Set-Content -LiteralPath $versionFile -Encoding ascii
Invoke-Checked $csc @('/nologo','/target:winexe','/platform:x64','/optimize+',"/win32icon:$icon",
    '/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll',"/reference:$webCore","/reference:$webWinForms",
    "/out:$payload\Reglatrix.exe",(Join-Path $PSScriptRoot 'Program.cs'),$versionFile)
Copy-Item -LiteralPath $icon, (Join-Path $PSScriptRoot 'runtime.py'), (Join-Path $root '.env.example'), (Join-Path $root 'LICENSE') -Destination $payload
"Reglatrix desktop $Version" | Set-Content -LiteralPath (Join-Path $payload '.reglatrix-install') -Encoding ascii
& (Join-Path $PSScriptRoot 'branding.ps1') -IconPath $icon -OutputDirectory $assets

Push-Location $root
try {
    Invoke-Checked pnpm.cmd @('--dir','frontend','install','--frozen-lockfile')
    Invoke-Checked pnpm.cmd @('--dir','frontend','build')
    $frontend = Join-Path $payload 'frontend'
    $null = New-Item -ItemType Directory -Force $frontend
    Copy-Item -LiteralPath (Join-Path $root 'frontend\dist') -Destination $frontend -Recurse
    $files = git ls-files -- backend
    if ($LASTEXITCODE -ne 0) { throw 'Unable to list the committed backend source files.' }
    $files | Where-Object { $_ -notmatch '(^|/)test_.*\.py$|(^|/)tests?/' } | ForEach-Object {
        $destination = Join-Path $payload $_
        $null = New-Item -ItemType Directory -Force (Split-Path -Parent $destination)
        Copy-Item -LiteralPath (Join-Path $root $_) -Destination $destination
    }
}
finally { Pop-Location }

foreach ($name in @('.env', 'database-password.txt', 'postgres-data')) {
    if (Get-ChildItem -LiteralPath $payload -Recurse -Force -Filter $name) { throw "Unexpected private file or directory: $name" }
}
function Inline-Path([string] $Path) { return $Path.Replace('$','$$') }
$installedFiles = Get-ChildItem -LiteralPath $payload -Recurse -Force -File | ForEach-Object {
    'Delete "$INSTDIR\' + (Inline-Path $_.FullName.Substring($payload.Length + 1)) + '"'
}
$installedDirs = Get-ChildItem -LiteralPath $payload -Recurse -Force -Directory | Sort-Object { $_.FullName.Length } -Descending | ForEach-Object {
    'RMDir "$INSTDIR\' + (Inline-Path $_.FullName.Substring($payload.Length + 1)) + '"'
}
Set-Content -LiteralPath (Join-Path $assets 'uninstall-files.nsh') -Value ($installedFiles + $installedDirs) -Encoding utf8BOM
$installer = Join-Path $output "Reglatrix-Setup-$Version-x64.exe"
Invoke-Checked $Nsis @('/V3',"/DVERSION=$Version","/DOUTPUT=$installer","/DPAYLOAD=$payload","/DASSETS=$assets",(Join-Path $PSScriptRoot 'installer.nsi'))
Get-Item -LiteralPath $installer
