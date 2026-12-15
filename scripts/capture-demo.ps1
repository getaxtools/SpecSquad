<#
.SYNOPSIS
  Records the listing demo GIF from a fixed screen region.

.DESCRIPTION
  Captures the Extension Development Host window with ffmpeg's gdigrab, then
  encodes a GIF using a generated palette, which keeps the tier chips and the
  board text legible at 1000 px. Writes packages/vscode/media/demo.gif.

  Record the SECOND VS Code window that F5 opens (titled "... basic"), not the
  development one. See docs/demo-gif.md for the prep steps and the five shots.

  Nothing is overwritten without -Force: an existing demo.gif stops the script.

.EXAMPLE
  # 1. Press F5, prepare the board per docs/demo-gif.md.
  # 2. Find the capture region:
  powershell -ExecutionPolicy Bypass -File scripts/capture-demo.ps1 -ShowRegion

  # 3. Record 10 seconds after a 5 second countdown:
  powershell -ExecutionPolicy Bypass -File scripts/capture-demo.ps1 -Seconds 10 -Delay 5
#>
[CmdletBinding()]
param(
  # Capture width in pixels. 0 means the primary screen's width.
  [int]$Width = 0,
  # Capture height in pixels. 0 means the primary screen's height.
  [int]$Height = 0,
  # Left edge of the capture region on the virtual desktop.
  [int]$X = 0,
  # Top edge of the capture region.
  [int]$Y = 0,
  # Recording length in seconds. The docs target 8-10 s.
  [ValidateRange(1, 60)][double]$Seconds = 10,
  # Countdown before recording starts, to let you reach the board.
  [ValidateRange(0, 60)][int]$Delay = 5,
  # Frames per second. The docs target 12-15.
  [ValidateRange(5, 30)][int]$Fps = 14,
  # Exported width. The listing serves the GIF at 1000 px.
  [int]$OutWidth = 1000,
  # Print the window rectangles that look like the Extension Host, then exit.
  [switch]$ShowRegion,
  # Capture only the window whose title contains this text, and raise it first.
  # Defaults to the Extension Development Host, so the development window and
  # the terminal running this script cannot appear in the recording.
  [string]$Window = 'Extension Development Host',
  # Capture the whole screen instead of a single window.
  [switch]$FullScreen,
  # Overwrite an existing demo.gif.
  [switch]$Force
)

$ErrorActionPreference = 'Stop'

# --- locate the repo so the script works from any directory --------------
$repo = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $repo 'packages/vscode'))) {
  throw "could not find the repo root from $PSScriptRoot"
}
$out = Join-Path $repo 'packages/vscode/media/demo.gif'

# --- -ShowRegion: list candidate windows and their rectangles ------------
if ($ShowRegion) {
  # System.Windows.Forms ships with .NET, so this needs no C# compilation:
  # Add-Type with inline source fails on machines where the temp directory is
  # locked down.
  Add-Type -AssemblyName System.Windows.Forms

  Write-Host ""
  Write-Host "Screens:" -ForegroundColor Cyan
  foreach ($s in [System.Windows.Forms.Screen]::AllScreens) {
    $b = $s.Bounds
    $tag = if ($s.Primary) { ' (primary)' } else { '' }
    Write-Host ("  {0}{1}: {2}x{3} at ({4},{5})" -f $s.DeviceName, $tag, $b.Width, $b.Height, $b.X, $b.Y)
  }

  Write-Host ""
  Write-Host "VS Code windows:" -ForegroundColor Cyan
  $wins = Get-Process -Name Code -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle }
  if (-not $wins) {
    Write-Host "  none found. Press F5 first, then re-run this."
  } else {
    foreach ($w in $wins) { Write-Host "  $($w.MainWindowTitle)" }
  }

  Write-Host ""
  Write-Host "Record the window titled '... basic' (the sample repo), not the development one."
  Write-Host "Maximize it on one screen, then capture that screen's region, for example:"
  Write-Host "  powershell -ExecutionPolicy Bypass -File scripts/capture-demo.ps1 -X 0 -Y 0 -Width 1280 -Height 800"
  Write-Host ""
  Write-Host "Tip: a 1280x800 region from (0,0) captures the top-left of the primary screen."
  exit 0
}

# --- preflight -----------------------------------------------------------
$ffmpeg = Get-Command ffmpeg -ErrorAction SilentlyContinue
if (-not $ffmpeg) {
  # A terminal opened before the install keeps the old PATH. Re-read it from the
  # registry rather than making the user restart the shell.
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' +
              [Environment]::GetEnvironmentVariable('Path', 'User')
  $ffmpeg = Get-Command ffmpeg -ErrorAction SilentlyContinue
  if ($ffmpeg) { Write-Host "Found ffmpeg after refreshing PATH for this run." -ForegroundColor DarkGray }
}
if (-not $ffmpeg) {
  throw "ffmpeg is not on PATH. Install it with:  winget install Gyan.FFmpeg  then open a new terminal."
}

if ((Test-Path $out) -and -not $Force) {
  throw "$out already exists. Pass -Force to overwrite it."
}

# Prefer capturing the Extension Host window alone: a full-screen capture picks
# up the development window and this terminal whenever focus moves.
$targetTitle = $null
if (-not $FullScreen -and ($Width -le 0 -or $Height -le 0)) {
  $proc = Get-Process -Name Code -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowTitle -like "*$Window*" } | Select-Object -First 1
  if ($proc) {
    $targetTitle = $proc.MainWindowTitle
    Write-Host "Found window: $targetTitle" -ForegroundColor Cyan
    # Raise it so it is not behind this terminal when the capture starts.
    try {
      Add-Type -AssemblyName Microsoft.VisualBasic
      [Microsoft.VisualBasic.Interaction]::AppActivate($proc.Id)
      Start-Sleep -Milliseconds 400
    } catch {
      Write-Warning "could not raise the window; click it during the countdown."
    }
  } else {
    Write-Warning "no VS Code window matching '$Window'. Press F5 first, or pass -FullScreen."
    Write-Warning "falling back to the whole primary screen."
  }
}

if (-not $targetTitle -and ($Width -le 0 -or $Height -le 0)) {
  Add-Type -AssemblyName System.Windows.Forms
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  if ($Width -le 0) { $Width = $b.Width }
  if ($Height -le 0) { $Height = $b.Height }
  Write-Host "Capturing the primary screen: ${Width}x${Height}" -ForegroundColor Cyan
}

# gdigrab needs even dimensions for most filters; round down rather than fail late.
if ($Width % 2) { $Width-- }
if ($Height % 2) { $Height-- }

$tmp = Join-Path ([System.IO.Path]::GetTempPath()) "specsquad-demo-$PID"
New-Item -ItemType Directory -Path $tmp -Force | Out-Null
$raw = Join-Path $tmp 'raw.mkv'
$palette = Join-Path $tmp 'palette.png'

try {
  # --- countdown ---------------------------------------------------------
  if ($Delay -gt 0) {
    Write-Host ""
    $what = if ($targetTitle) { "the '$Window' window" } else { "${Width}x${Height} at ($X,$Y)" }
    Write-Host "Recording ${Seconds}s of $what in..." -ForegroundColor Cyan
    for ($i = $Delay; $i -gt 0; $i--) {
      Write-Host "  $i" -ForegroundColor Yellow
      Start-Sleep -Seconds 1
    }
  }
  Write-Host "RECORDING - run the five shots now." -ForegroundColor Green

  # --- capture (lossless, so the encode step decides quality) -------------
  if ($targetTitle) {
    # Window mode follows the window, so the terminal and the development
    # window stay out of frame even if focus moves.
    & ffmpeg -hide_banner -loglevel error -y `
      -f gdigrab -framerate $Fps -t $Seconds -i "title=$targetTitle" `
      -c:v libx264 -preset ultrafast -qp 0 $raw
  } else {
    & ffmpeg -hide_banner -loglevel error -y `
      -f gdigrab -framerate $Fps -offset_x $X -offset_y $Y -video_size "${Width}x${Height}" `
      -t $Seconds -i desktop -c:v libx264 -preset ultrafast -qp 0 $raw
  }
  if ($LASTEXITCODE -ne 0) { throw "ffmpeg capture failed with exit code $LASTEXITCODE" }

  Write-Host "Captured. Encoding the GIF..." -ForegroundColor Cyan

  # --- palette pass: far better colour than a naive gif encode ------------
  # -2 keeps the aspect ratio but rounds the height to an even number: a window
  # capture can be any size, and an odd dimension breaks some filters.
  $scale = "scale=${OutWidth}:-2:flags=lanczos"
  & ffmpeg -hide_banner -loglevel error -y -i $raw `
    -vf "$scale,palettegen=stats_mode=diff" $palette
  if ($LASTEXITCODE -ne 0) { throw "ffmpeg palettegen failed with exit code $LASTEXITCODE" }

  & ffmpeg -hide_banner -loglevel error -y -i $raw -i $palette `
    -lavfi "$scale,paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle" `
    -loop 0 $out
  if ($LASTEXITCODE -ne 0) { throw "ffmpeg paletteuse failed with exit code $LASTEXITCODE" }
}
finally {
  # Best effort: a lingering ffmpeg handle makes this throw a Win32 exception
  # that -ErrorAction cannot suppress, and a leftover temp dir must not fail
  # a recording that otherwise succeeded.
  try { Remove-Item -Recurse -Force $tmp -ErrorAction Stop } catch { }
}

# --- report against the targets in docs/demo-gif.md ----------------------
$size = (Get-Item $out).Length
$mb = [math]::Round($size / 1MB, 2)
Write-Host ""
Write-Host "Wrote $out" -ForegroundColor Green
Write-Host "  size: $mb MB"
if ($size -gt 2.5MB) {
  Write-Warning "over the 2.5 MB listing budget. Re-run with a lower -Fps (12) or a shorter -Seconds, or a smaller -OutWidth."
} else {
  Write-Host "  within the 2.5 MB budget." -ForegroundColor Green
}
Write-Host ""
Write-Host "Check the loop seam: the last frame should match the first."
Write-Host "Then release it with:  bash scripts/release-demo.sh 0.1.3"
