<#
.SYNOPSIS
  Copies FFmpeg and FFprobe (and their license) into src-tauri/resources/ffmpeg
  so `npm run app:build:full` can ship them inside the installer.

.DESCRIPTION
  ClipForge Studio runs ffmpeg.exe / ffprobe.exe as separate programs. The
  installed app looks for them first in its own "ffmpeg" folder, then on PATH
  and in common install places (see src-tauri/src/services/tools.rs).

  FFmpeg builds are licensed separately (usually GPL v3 or LGPL). When you
  distribute an installer that contains them you must also pass on their
  license and make their exact source code available: see docs/RELEASE.md.

.PARAMETER From
  The folder that contains ffmpeg.exe and ffprobe.exe. Defaults to the folder of
  the ffmpeg found on PATH. A build folder's LICENSE / README.txt (one level up
  from bin\) are copied too.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\bundle-ffmpeg.ps1
  powershell -ExecutionPolicy Bypass -File scripts\bundle-ffmpeg.ps1 -From C:\ffmpeg\bin
#>
param([string]$From)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$dest = Join-Path $root "src-tauri\resources\ffmpeg"

if (-not $From) {
  $cmd = Get-Command ffmpeg.exe -ErrorAction SilentlyContinue
  if (-not $cmd) { throw "ffmpeg.exe is not on PATH. Pass -From <folder containing ffmpeg.exe and ffprobe.exe>." }
  $From = Split-Path -Parent $cmd.Source
}
foreach ($tool in "ffmpeg.exe", "ffprobe.exe") {
  if (-not (Test-Path (Join-Path $From $tool) -PathType Leaf)) { throw "$tool not found in $From" }
}

New-Item -ItemType Directory -Force $dest | Out-Null
Get-ChildItem $dest -File | Remove-Item -Force
Copy-Item (Join-Path $From "ffmpeg.exe"), (Join-Path $From "ffprobe.exe") $dest

# License and build notes: next to bin\ in the common Windows builds.
$buildDir = Split-Path -Parent $From
$copied = @()
foreach ($name in "LICENSE", "LICENSE.txt", "README.txt") {
  foreach ($dir in $From, $buildDir) {
    $f = Join-Path $dir $name
    if (Test-Path $f -PathType Leaf) { Copy-Item $f (Join-Path $dest $name); $copied += $name; break }
  }
}

$version = (& (Join-Path $dest "ffmpeg.exe") -hide_banner -version | Select-Object -First 1)
$config = (& (Join-Path $dest "ffmpeg.exe") -hide_banner -version | Select-String "^configuration:" | Select-Object -First 1).Line
$license = if ($config -match "--enable-gpl") { if ($config -match "--enable-version3") { "GPL v3" } else { "GPL v2 or later" } }
  elseif ($config -match "--enable-version3") { "LGPL v3" } else { "LGPL v2.1 or later" }
@"
FFmpeg bundled with ClipForge Studio
====================================

$version
License of this build: $license (see LICENSE in this folder)

ClipForge Studio starts ffmpeg.exe and ffprobe.exe as separate programs; it
does not link to FFmpeg's libraries. FFmpeg is free software by the FFmpeg
developers: https://ffmpeg.org

Source code: the exact source for this build is listed in README.txt in this
folder (when the build provides one) and is available from the distributor of
ClipForge Studio on request, as the license requires.

Build configuration:
$config
"@ | Set-Content -Encoding utf8 (Join-Path $dest "FFMPEG-NOTICE.txt")

if (-not ($copied -match "LICENSE")) {
  Write-Warning "No LICENSE file was found next to this FFmpeg build. Add the matching license text to $dest before distributing."
}
$size = (Get-ChildItem $dest -File | Measure-Object Length -Sum).Sum / 1MB
Write-Host ("Bundled {0} ({1}) into {2}: {3:N0} MB" -f $version, $license, $dest, $size)
