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

# Playback test clips: each frame's red level encodes its frame number,
# R = (frame mod 32) * 8, so a sampled pixel tells which source frame is shown.
# Green/blue identify the clip. 640x360, 30 fps, 12 s, with a tone.
foreach ($clip in @(@{ name = "frames-green.mp4"; g = 200; b = 0 }, @{ name = "frames-blue.mp4"; g = 0; b = 200 })) {
    $geq = "geq=r='mod(N,32)*8':g='$($clip.g)':b='$($clip.b)'"
    Invoke-FFmpeg @("-f", "lavfi", "-i", "color=c=black:size=640x360:rate=30:duration=12,format=gbrp,$geq",
                    "-f", "lavfi", "-i", "sine=frequency=550:duration=12",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "12", "-c:a", "aac", "-shortest", $clip.name)
}
# Overlay: left half opaque red, right half fully transparent.
Invoke-FFmpeg @("-f", "lavfi", "-i", "color=c=red:size=320x360,format=rgba",
                "-f", "lavfi", "-i", "color=c=black@0.0:size=320x360,format=rgba",
                "-filter_complex", "[0][1]hstack,format=rgba", "-frames:v", "1", "overlay-half-red.png")

# Preview/final-render parity: an asymmetric gradient with soft detail, so
# flips, crops, blur and sharpen all change the sampled pixels. Lossless PNG.
Invoke-FFmpeg @("-f", "lavfi", "-i", "color=c=black:size=640x360,format=gbrp,geq=r='X*255/W':g='Y*255/H':b='128+90*sin(X/9)*cos(Y/7)'",
                "-frames:v", "1", "parity-pattern.png")

# Negative cases: a corrupt "video" and an unsupported file type.
Set-Content -Path "corrupt-video.mp4" -Value "this is not a real video file" -Encoding ascii
Set-Content -Path "notes.txt" -Value "unsupported format" -Encoding ascii

Get-ChildItem $out | Select-Object Name, @{ n = "KB"; e = { [math]::Round($_.Length / 1KB, 1) } } | Format-Table -AutoSize
