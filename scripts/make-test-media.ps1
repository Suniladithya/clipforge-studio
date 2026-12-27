# Generates small, real media files in every supported format for manual
# testing of the media library. Requires ffmpeg on PATH.
# Usage:  powershell -ExecutionPolicy Bypass -File scripts\make-test-media.ps1
$ErrorActionPreference = "Stop"
$out = Join-Path $PSScriptRoot "..\test-media"
New-Item -ItemType Directory -Force $out | Out-Null
Set-Location $out

function Invoke-FFmpeg([string[]]$ArgList) {
    & ffmpeg -hide_banner -loglevel error -y @ArgList
    if ($LASTEXITCODE -ne 0) { throw "ffmpeg failed: $ArgList" }
}

$video = @("-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=8",
           "-f", "lavfi", "-i", "sine=frequency=440:duration=8")

Invoke-FFmpeg ($video + @("-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", "sample-h264.mp4"))
Invoke-FFmpeg ($video + @("-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", "sample-quicktime.mov"))
Invoke-FFmpeg ($video + @("-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "libmp3lame", "-shortest", "sample-matroska.mkv"))
Invoke-FFmpeg ($video + @("-c:v", "mpeg4", "-q:v", "5", "-c:a", "libmp3lame", "-shortest", "sample-xvid.avi"))
Invoke-FFmpeg ($video + @("-c:v", "libvpx-vp9", "-b:v", "500k", "-deadline", "realtime", "-c:a", "libopus", "-shortest", "sample-vp9.webm"))
# A portrait 25 fps video without audio.
Invoke-FFmpeg @("-f", "lavfi", "-i", "testsrc2=size=720x1280:rate=25:duration=5", "-c:v", "libx264", "-pix_fmt", "yuv420p", "portrait-no-audio.mp4")

$tone = @("-f", "lavfi", "-i", "sine=frequency=330:duration=6:sample_rate=48000")
Invoke-FFmpeg ($tone + @("-ac", "2", "-c:a", "libmp3lame", "-b:a", "128k", "tone-stereo.mp3"))
Invoke-FFmpeg ($tone + @("-ac", "1", "tone-mono.wav"))
Invoke-FFmpeg ($tone + @("-ac", "2", "-c:a", "aac", "-f", "adts", "tone-stereo.aac"))

$still = @("-f", "lavfi", "-i", "testsrc2=size=1920x1080", "-frames:v", "1")
Invoke-FFmpeg ($still + @("still-1080p.png"))
Invoke-FFmpeg ($still + @("-q:v", "3", "still-photo.jpg"))
Invoke-FFmpeg (@("-f", "lavfi", "-i", "mandelbrot=size=1024x768", "-frames:v", "1", "-q:v", "3", "fractal.jpeg"))
Invoke-FFmpeg ($still + @("-c:v", "libwebp", "still-web.webp"))

# Negative cases: a corrupt "video" and an unsupported file type.
Set-Content -Path "corrupt-video.mp4" -Value "this is not a real video file" -Encoding ascii
Set-Content -Path "notes.txt" -Value "unsupported format" -Encoding ascii

Get-ChildItem $out | Select-Object Name, @{ n = "KB"; e = { [math]::Round($_.Length / 1KB, 1) } } | Format-Table -AutoSize
