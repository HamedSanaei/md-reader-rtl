$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$sourcePath = Join-Path $repoRoot 'media\icon.png'
$buildDir = Join-Path $PSScriptRoot '..\build'
$appxDir = Join-Path $buildDir 'appx'
New-Item -ItemType Directory -Force -Path $buildDir, $appxDir | Out-Null

$source = [System.Drawing.Image]::FromFile($sourcePath)
try {
  function New-ResizedPngBytes([int]$width, [int]$height, [System.Drawing.Color]$bg, [switch]$contain) {
    $bmp = New-Object System.Drawing.Bitmap($width, $height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    try {
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      try {
        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
        $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
        $g.Clear($bg)
        if ($contain) {
          $side = [Math]::Min($width, $height)
          $x = [int](($width - $side) / 2)
          $y = [int](($height - $side) / 2)
          $g.DrawImage($source, $x, $y, $side, $side)
        } else {
          $g.DrawImage($source, 0, 0, $width, $height)
        }
      } finally {
        $g.Dispose()
      }
      $ms = New-Object System.IO.MemoryStream
      try {
        $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
        return $ms.ToArray()
      } finally {
        $ms.Dispose()
      }
    } finally {
      $bmp.Dispose()
    }
  }

  $transparent = [System.Drawing.Color]::Transparent
  $brandBg = [System.Drawing.ColorTranslator]::FromHtml('#172554')

  # Dedicated VS Code Marketplace icon; keep the full-resolution source for desktop and Store assets.
  [System.IO.File]::WriteAllBytes((Join-Path $repoRoot 'media\marketplace-icon.png'), (New-ResizedPngBytes 256 256 $transparent))

  # Multi-resolution ICO with PNG-encoded frames (supported on Windows Vista/10/11)
  $sizes = @(16, 32, 48, 64, 128, 256)
  $frames = @()
  foreach ($s in $sizes) {
    $frames += ,@($s, (New-ResizedPngBytes $s $s $transparent))
  }

  $icoStream = New-Object System.IO.MemoryStream
  $writer = New-Object System.IO.BinaryWriter($icoStream)
  try {
    # ICONDIR header
    $writer.Write([uint16]0)
    $writer.Write([uint16]1)
    $writer.Write([uint16]$frames.Count)
    $offset = 6 + (16 * $frames.Count)
    foreach ($frame in $frames) {
      $size = $frame[0]
      $bytes = $frame[1]
      $dim = if ($size -ge 256) { [byte]0 } else { [byte]$size }
      $writer.Write($dim)
      $writer.Write($dim)
      $writer.Write([byte]0)
      $writer.Write([byte]0)
      $writer.Write([uint16]1)
      $writer.Write([uint16]32)
      $writer.Write([uint32]$bytes.Length)
      $writer.Write([uint32]$offset)
      $offset += $bytes.Length
    }
    foreach ($frame in $frames) {
      $writer.Write([byte[]]$frame[1])
    }
    [System.IO.File]::WriteAllBytes((Join-Path $buildDir 'icon.ico'), $icoStream.ToArray())
  } finally {
    $writer.Dispose()
    $icoStream.Dispose()
  }

  # Microsoft Store AppX visual assets (derived directly from media/icon.png + brand color #172554)
  [System.IO.File]::WriteAllBytes((Join-Path $appxDir 'StoreLogo.png'), (New-ResizedPngBytes 50 50 $transparent))
  [System.IO.File]::WriteAllBytes((Join-Path $appxDir 'Square44x44Logo.png'), (New-ResizedPngBytes 44 44 $transparent))
  [System.IO.File]::WriteAllBytes((Join-Path $appxDir 'Square150x150Logo.png'), (New-ResizedPngBytes 150 150 $transparent))
  [System.IO.File]::WriteAllBytes((Join-Path $appxDir 'Wide310x150Logo.png'), (New-ResizedPngBytes 310 150 $brandBg -contain))
  [System.IO.File]::WriteAllBytes((Join-Path $appxDir 'SmallTile.png'), (New-ResizedPngBytes 71 71 $transparent))
  [System.IO.File]::WriteAllBytes((Join-Path $appxDir 'LargeTile.png'), (New-ResizedPngBytes 310 310 $brandBg -contain))

  Write-Output 'Generated desktop/build/icon.ico and AppX visual assets from media/icon.png.'
} finally {
  $source.Dispose()
}
