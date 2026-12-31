# Installing and using ClipForge Studio

ClipForge Studio is an offline video editor for Windows 10 and 11 (64-bit). Nothing you edit is uploaded.

## System requirements

| | Minimum (tested) | Notes |
|---|---|---|
| Windows | 10 (22H2) or 11, 64-bit | |
| CPU | 4 threads, e.g. Intel Core i3-1005G1 | Exports and proxies use 2 FFmpeg threads at a time, at below-normal priority |
| GPU | Integrated graphics with WebGL 2 | Preview is drawn with WebGL |
| RAM | 8 GB | |
| Disk | 300 MB for the app with FFmpeg, plus cache space | Preview proxies need about 20 MB per minute of video |
| WebView2 Runtime | Preinstalled on Windows 10/11 | The installer downloads it if it's missing (needs internet once) |
| FFmpeg + FFprobe | Included in the "full" installer | Otherwise install them yourself (below) |

## Install

There are two installers in `src-tauri/target/release/bundle/nsis/` after a build (see [RELEASE.md](RELEASE.md)):

- **`ClipForge Studio_<version>_x64-setup.exe`, built with FFmpeg ("full")**: everything included. Use this one.
- **Built without FFmpeg ("lite")**: a few MB. It needs FFmpeg installed separately.

Steps:

1. Run the setup file. Windows SmartScreen may say "Windows protected your PC" because the installer isn't code-signed
   yet. Choose **More info → Run anyway** only if you got the file from a source you trust.
2. The installer installs for the current user only (no administrator rights needed), into
   `%LOCALAPPDATA%\ClipForge Studio`, and adds a Start menu shortcut.
3. Start **ClipForge Studio** from the Start menu.

### FFmpeg for the lite installer

If the status bar at the bottom says **FFmpeg not found**, a banner explains what to do. Either:

- open PowerShell and run `winget install Gyan.FFmpeg`, or
- download a Windows build of FFmpeg, unzip it and move the folder so that `C:\ffmpeg\bin\ffmpeg.exe` exists.

Then press **Check again** in the banner or the status bar. You don't need to restart the app.

ClipForge looks for FFmpeg in this order: the copy that came with the installer, an `ffmpeg` folder next to
`clipforge-studio.exe`, every folder on `PATH`, then the winget, Chocolatey and Scoop install folders,
`C:\ffmpeg\bin` and `C:\Program Files\ffmpeg\bin`. Hover over **FFmpeg** in the status bar to see which copy it uses.

## Uninstall

Use **Settings → Apps → ClipForge Studio → Uninstall**, or *Uninstall ClipForge Studio* in the Start menu.
The uninstaller removes the program. Your project files (`.cfproj`) and your media are never touched.
To remove the app's own data as well, delete `%LOCALAPPDATA%\com.clipforge.studio`. It holds the project database,
recent projects, templates, and the thumbnail, proxy and waveform caches.

## Quick start

1. **New project**: *File → New project* (Ctrl+N). Pick an aspect ratio, frame rate and optionally a template.
2. **Import media**: drag files onto the Media panel, or use **Import**. It accepts MP4, MOV, MKV, WebM, AVI, MP3,
   WAV, AAC, PNG, JPG and WebP. A low-resolution preview proxy is made in the background for each video,
   so preview stays smooth on integrated graphics. Your original files are never changed.
3. **Edit**: drag clips to the timeline. Trim by dragging clip edges, split with **S**, and move clips between
   tracks. Use the Inspector on the right for adjustments, effects, transitions, keyframes, speed, reverse, volume
   and fades. Use the **Subtitles** tab for captions; it imports and exports SRT.
4. **Save**: Ctrl+S saves a `.cfproj` file. The previous version is kept as `.cfproj.bak`. Unsaved edits are also kept
   in a working copy. If the app or PC crashes, ClipForge offers to recover them next time it starts.
5. **Export**: **Export** (top right) creates an H.264/AAC MP4 at 720p or 1080p (24, 25, 30 or 60 fps). Pick a destination and quality.
   Exporting runs at low priority, so you can keep working. Subtitles can be burned in or saved as an `.srt` file.

### Missing media

If a file a project uses was moved or renamed, the project still opens and the clip shows as missing.
**Relink** lets you point at the file, or at a folder to search.

### Keyboard shortcuts

The keyboard button on the timeline toolbar shows this list in the app.

| Keys | Action |
|---|---|
| Ctrl+N / Ctrl+O | New project / open project |
| Ctrl+S / Ctrl+Shift+S | Save / Save as |
| Space | Play / pause |
| S or Ctrl+B | Split at playhead |
| Delete or Backspace | Delete selected clips |
| Ctrl+D | Duplicate selected clips |
| Ctrl+A / Esc | Select all clips / clear selection |
| Ctrl+Z / Ctrl+Y (or Ctrl+Shift+Z) | Undo / redo |
| ← / → | One frame back / forward |
| Shift+← / → | One second back / forward |
| ↑ / ↓ | Previous / next clip edge |
| Shift+↑ / ↓ | Previous / next marker |
| Home / End | Start / end of the timeline |
| T | Add text at playhead |
| M | Add marker at playhead |
| N | Snapping on/off (hold Alt while dragging to invert) |
| = / - | Zoom in / out (or Ctrl+mouse wheel) |

## Where your data is

| What | Where |
|---|---|
| Projects | Wherever you save them (`.cfproj`, plus `.cfproj.bak`) |
| Your media | Stays where it was. Only its path is stored. |
| App database (recent projects, templates, unsaved working copy) | `%LOCALAPPDATA%\com.clipforge.studio\clipforge.db` |
| Thumbnails, proxies, waveforms (can be deleted; they're rebuilt) | `%LOCALAPPDATA%\com.clipforge.studio\` |

At every start, ClipForge removes cache files that no project uses any more. Examples are files left by a reversal or
export that was interrupted, and proxies of media you removed.

## Troubleshooting

| Problem | What to do |
|---|---|
| "FFmpeg not found" banner | Install FFmpeg (above), then press **Check again** |
| A file won't import | The error is shown on the file in the Media panel. Usually the file is damaged or isn't a media file. Check that it plays in another player. |
| Preview stutters | Wait for the proxy to finish (progress shows on the media thumbnail). Close other heavy apps. Lower the preview zoom. |
| Export failed | The message says why: no space on the drive, the destination isn't writable, or a source file is missing. Fix it and export again. The partial file is removed. |
| The app closed unexpectedly | Start it again and choose **Recover** to restore unsaved edits. |
| Blank window on start | Repair or install the [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) |
