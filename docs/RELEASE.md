# Building a Windows release

There are two installers, both NSIS and both per-user (no administrator rights needed):

| | Command | Size (0.9.0) | FFmpeg |
|---|---|---|---|
| **Full** | `npm run app:build:full` | see the testing report | Bundled in `<install dir>\ffmpeg\` |
| **Lite** | `npm run app:build` | a few MB | Found on the PC (PATH, winget, Chocolatey, Scoop, `C:\ffmpeg\bin`) |

The output is `src-tauri\target\release\bundle\nsis\ClipForge Studio_<version>_x64-setup.exe`.
The two builds produce the same file name, so rename or move one before building the other.

## Steps

1. Prerequisites: those in the README (Node, Rust MSVC, VS Build Tools), plus an FFmpeg build for the full installer.
2. Set the version in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json` (keep them equal).
3. Check everything:
   ```powershell
   npm run typecheck; npm test; npm run build
   cd src-tauri; cargo clippy --all-targets --no-default-features -- -D warnings; cargo test --lib --no-default-features; cd ..
   ```
4. Full installer only: copy FFmpeg in. By default it uses the ffmpeg on PATH; `-From <folder>` picks another build.
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\bundle-ffmpeg.ps1
   ```
   This fills `src-tauri\resources\ffmpeg\` (git-ignored) with `ffmpeg.exe`, `ffprobe.exe`, the build's `LICENSE` and
   `README.txt`, and a generated `FFMPEG-NOTICE.txt`.
5. Build: `npm run app:build:full` or `npm run app:build`. On a 4-thread i3 a clean release build takes 10–20 minutes,
   because of LTO and a single codegen unit (chosen for a smaller, faster binary).
6. Regenerate `docs/THIRD-PARTY-NOTICES.md` if dependencies changed.
7. Test the installer on a PC (or VM) that has never had ClipForge or FFmpeg (see the checklist below).

## Smaller FFmpeg

The gyan.dev **full** build is about 230 MB per executable. ClipForge uses:
- **Encoders:** libx264 (and `h264_qsv` when Quick Sync is chosen), AAC, libwebp, PNG, FFV1, MPEG-4 and PCM.
- **Muxers:** MP4, Matroska and WAV.
- **Filters:** `scale`, `overlay`, `crop`, `pad`, `rotate`, `perspective`, `geq`, `trim`/`atrim`, `setpts`,
  `atempo`, `amix`, `volume`, `reverse`/`areverse`, `sendcmd`/`asendcmd`.

Text and subtitles are drawn by the app, so neither `drawtext` nor libass is needed. A smaller build that has these
features works. Run `cargo test` and an export of every effect against it before switching; that hasn't been done
yet.

## Licensing checklist (before publishing an installer)

- **ClipForge Studio's own license:** the repository has none yet. Pick one and add `LICENSE` before distributing.
  Without a license, others have no rights to the code.
- **FFmpeg (full installer):** the bundled gyan.dev build is **GPL v3** (`--enable-gpl --enable-version3`).
  ClipForge runs it as a separate program, so ClipForge's own code isn't affected by the GPL. Distributing the
  executables, though, requires that you:
  - ship its license text (done: `ffmpeg\LICENSE`);
  - make the **exact corresponding source** available. For example, publish the FFmpeg source archive for that commit
    (listed in `ffmpeg\README.txt`) next to the installer on the release page, together with the build scripts of
    the libraries it includes. A link to someone else's server alone isn't enough under GPL v3 §6 unless you make
    sure it stays available.

  If that is too much, ship the **lite** installer and let users install FFmpeg themselves. Another option is an
  LGPL build of FFmpeg without libx264, but then export would need another H.264 encoder: Intel Quick Sync (`qsv`)
  works on the target laptop.
- **Rust and npm dependencies:** all permissive (MIT, Apache-2.0, BSD, Zlib, Unicode, MPL-2.0 for five CSS-parsing
  crates). See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). Ship that file with the release.
- **Code signing:** the installer is unsigned, so Windows SmartScreen warns on first run. Sign the installer and
  `clipforge-studio.exe` with a code-signing certificate (`bundle.windows.certificateThumbprint` in
  `tauri.conf.json`) to remove the warning.

## Clean-machine checklist

On a fresh Windows 10/11 user account or VM, without FFmpeg:

1. Install from the setup file. No admin prompt should appear. It installs to `%LOCALAPPDATA%\ClipForge Studio`.
2. Start it from the Start menu. The status bar shows the FFmpeg version (full) or the "FFmpeg not found" banner (lite).
3. Lite only: run `winget install Gyan.FFmpeg`, then press **Check again**. The status should turn green without a
   restart.
4. Import a phone video, an MP3 and a PNG. Thumbnails and proxies should be created.
5. Edit, save a project, close, reopen it. The timeline should be unchanged.
6. Export 720p and 1080p MP4s and play them in the Windows Media Player app.
7. Kill the app from Task Manager while it has unsaved edits, then restart. It should offer to recover them.
8. Uninstall from Settings → Apps. The program folder is removed and your projects and media are untouched.
