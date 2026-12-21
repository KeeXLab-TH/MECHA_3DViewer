Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$src = Join-Path $root 'Logo.png'
$pub = Join-Path $root 'public'
New-Item -ItemType Directory -Force $pub | Out-Null

$img = [System.Drawing.Image]::FromFile($src)
$w = $img.Width
$h = $img.Height

function Save-Resized($bitmapSource, [int]$size, [string]$path) {
    $bmp = New-Object System.Drawing.Bitmap $size, $size
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.Clear([System.Drawing.Color]::White)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.DrawImage($bitmapSource, 0, 0, $size, $size)
    $g.Dispose()
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
}

# Full logo (with wordmark)
Save-Resized $img 512 (Join-Path $pub 'logo-full.png')

# Mascot only (robot + gear + orbit), padded to a white square
$cx = [int]($w * 0.095); $cy = [int]($h * 0.04)
$cw = [int]($w * 0.855); $ch = [int]($h * 0.65)
$side = $cw
$square = New-Object System.Drawing.Bitmap $side, $side
$g = [System.Drawing.Graphics]::FromImage($square)
$g.Clear([System.Drawing.Color]::White)
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$destY = [int](($side - $ch) / 2)
$srcRect = New-Object System.Drawing.Rectangle $cx, $cy, $cw, $ch
$dstRect = New-Object System.Drawing.Rectangle 0, $destY, $cw, $ch
$g.DrawImage($img, $dstRect, $srcRect, [System.Drawing.GraphicsUnit]::Pixel)
$g.Dispose()

Save-Resized $square 256 (Join-Path $pub 'logo-mark.png')
Save-Resized $square 64 (Join-Path $pub 'favicon.png')
Save-Resized $square 180 (Join-Path $pub 'apple-touch-icon.png')

$square.Dispose()
$img.Dispose()
Write-Host "Logo assets written to $pub (source ${w}x${h})"
