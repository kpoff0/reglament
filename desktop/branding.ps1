param(
    [Parameter(Mandatory)] [string] $IconPath,
    [Parameter(Mandatory)] [string] $OutputDirectory
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$artwork = @(
    @{ Name='welcome.bmp'; Width=164; Height=314; LogoSize=110; X=27; Y=74; Top='#16122a'; Bottom='#36244d' },
    @{ Name='header.bmp'; Width=150; Height=57; LogoSize=44; X=98; Y=6; Top='#ffffff'; Bottom='#ffffff' }
)
$icon = [Drawing.Icon]::new($IconPath, 256, 256)
try {
    $logo = $icon.ToBitmap()
    try {
        foreach ($item in $artwork) {
            $bounds = [Drawing.Rectangle]::new(0, 0, $item.Width, $item.Height)
            $canvas = [Drawing.Bitmap]::new($item.Width, $item.Height, [Drawing.Imaging.PixelFormat]::Format24bppRgb)
            try {
                $graphics = [Drawing.Graphics]::FromImage($canvas)
                try {
                    $top = [Drawing.ColorTranslator]::FromHtml($item.Top)
                    $bottom = [Drawing.ColorTranslator]::FromHtml($item.Bottom)
                    $vertical = [Drawing.Drawing2D.LinearGradientMode]::Vertical
                    $gradient = [Drawing.Drawing2D.LinearGradientBrush]::new($bounds, $top, $bottom, $vertical)
                    try { $graphics.FillRectangle($gradient, $bounds) }
                    finally { $gradient.Dispose() }
                    $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                    $graphics.DrawImage($logo, $item.X, $item.Y, $item.LogoSize, $item.LogoSize)
                } finally { $graphics.Dispose() }
                $canvas.Save((Join-Path $OutputDirectory $item.Name), [Drawing.Imaging.ImageFormat]::Bmp)
            } finally { $canvas.Dispose() }
        }
    } finally { $logo.Dispose() }
} finally { $icon.Dispose() }
