# ClipForge Studio 0.9.0: testing report

Tested on 31 December 2026 on the development laptop: Windows 10 Home 22H2, Intel Core i3-1005G1 (2 cores,
4 threads), Intel UHD integrated graphics, FFmpeg 9.1 (gyan.dev full build).

**Verdict: beta. Not production-ready yet.** Every planned feature works in automated end-to-end tests on this
laptop. Three things are still missing before a public release:
- a test on a clean Windows machine;
- a license for the project;
- a code-signed installer.

There is also a known preview performance limit for timelines with many overlapping video layers.

## What was tested in this phase

| Test | How | Result |
|---|---|---|
| Frontend unit tests | Vitest: timeline operations, undo/redo, snapping, save/load, compositor, clock, SRT, timecode | 102/102 pass |
| Backend unit and integration tests | `cargo test`: real FFmpeg imports, proxies, reverse, waveforms, export graph, project files, cache cleanup, FFmpeg locator | 44/44 pass |
| Lint and type checks | `tsc -b` strict, `cargo clippy -D warnings` | clean |
| Large media import | 63 files at once (60 clips, one 3-minute 1080p file, one corrupt file, one text file renamed `.mp4`), driven in the running app | 61 ready with thumbnails in 97 s; both bad files rejected with "Not a readable media file"; no crash |
| Many tracks | 14 tracks (7 video, 7 audio) with 120 clips built through the real edit commands | valid project; timeline renders only the visible clips |
| Multi-track playback | 6 s of playback across all tracks | UI stays at 60 fps (median frame 16.7 ms, 95th percentile 33 ms); video falls behind, see limitations |
| Keyboard shortcuts | All 28 checks sent as real key events | 28/28 pass |
| Save and reopen | Ctrl+S (native Save dialog), Ctrl+Shift+S (Save As), new project, Ctrl+O (native Open dialog) | file written with a `.bak`; the reopened timeline matches the saved one exactly (clips compared by source file) |
| FFmpeg rendering | Export of the 14-track, 20-second timeline to 720p MP4 | valid H.264/AAC file, 20.0 s long; took 135 s |
| FFmpeg errors | Corrupt and non-media files; FFmpeg missing (see installer test) | clear per-file error; an "FFmpeg not found" banner with install steps and **Check again** |
| Crash recovery | Phase 7 suite: the app was killed with unsaved edits, then restarted | recovery offered; Recover writes the project file (9/9) |
| Memory | JS heap during the stress run; media element pool | heap 25.6 → 44.8 MB after importing 63 files and building the 120-clip timeline. A leak was found and fixed: the video/audio element pool grew to 18 + 18 elements and never shrank. It now goes back to its normal size once elements sit unused for a few seconds. |
| Installer | Silent install, start with FFmpeg off PATH, FFmpeg-missing simulation, uninstall | 15/15. Silent per-user install in 26–48 s with no admin prompt. FFmpeg, its license and the Start menu shortcut were installed. With FFmpeg off PATH and the winget folder hidden, the bundled FFmpeg was found; the first check took 9.4 s. Without FFmpeg, the banner and Check again recovered without a restart. Clean close; uninstall removed the program and kept user data. |

The phase 3–7 end-to-end suites passed when their phases were committed. In this phase they weren't all rerun; the
stress suite above covers import, editing, save/open and export again.

## Working features

- **Media:** import by dialog or drag-and-drop (MP4, MOV, MKV, AVI, WebM, MP3, WAV, AAC, PNG, JPG, WebP). FFprobe
  reads the metadata. Thumbnails and low-resolution preview proxies are made in the background, and imports that
  were interrupted resume. Missing files are detected and can be relinked by file or by folder.
- **Timeline:** video and audio tracks; move, trim, split, delete, duplicate; snapping to clip edges, the playhead
  and markers; track lock, mute and hide; zoom; markers; full undo/redo.
- **Preview:** WebGL compositor with proxies, synced audio through Web Audio, 0.25×–2× playback speed, and full
  screen, and previewing only the selected clips.
- **Editing:** colour adjustments, effects, text with styles, transitions, keyframes, opacity and transform,
  volume and fades, speed and speed ramps, reverse, audio waveforms.
- **Subtitles:** a subtitle editor, SRT import and export, burn-in or `.srt` sidecar on export.
- **Projects:** `.cfproj` files ([format](project-format.md)); new, open, save, Save As, recent projects,
  templates, project settings; autosave of a working copy and of the file; crash recovery; `.bak` of the previous
  save. Original media is never modified.
- **Export:** H.264/AAC MP4 at 720p or 1080p, 24/25/30/60 fps, x264 or Intel Quick Sync, with progress, an ETA and
  cancel. It runs at below-normal priority.
- **Windows release:**
  - a per-user NSIS installer (no admin rights needed) that includes FFmpeg;
  - an FFmpeg locator: bundled copy, then PATH, then winget/Chocolatey/Scoop folders and `C:\ffmpeg\bin`;
  - a recheck without restarting;
  - startup cleanup of unused cache files.

## Incomplete

- **No test on a clean Windows install.** The installer was tested only on the development laptop. Because the
  install was launched from inside the Claude desktop app, Windows redirected it into that app's private storage.
  Installing, starting, the FFmpeg checks and uninstalling all worked there. A real check on a fresh VM or user
  account, using the checklist in [RELEASE.md](RELEASE.md), is still needed.
- **The lite installer wasn't built.** Its behaviour (no FFmpeg, banner, Check again) was tested by removing the
  bundled FFmpeg from an installed full build.
- **No project license.** Choose one before distributing.
- **The installer isn't code-signed.** Windows SmartScreen shows a warning.
- **FFmpeg's source isn't published.** Publishing the full installer requires offering the source of the bundled
  GPL v3 FFmpeg ([RELEASE.md](RELEASE.md)).
- **The notices file isn't inside the installer.** `THIRD-PARTY-NOTICES.md` is in the repository but not yet in the
  installer. FFmpeg's own license is included.
- **Export resolutions stop at 1080p.** 4K and other formats (WebM, ProRes) aren't offered.
- **A smaller FFmpeg build hasn't been tried.** The bundled one is the 441 MB full build, which compresses to a
  124 MB installer.

## Known bugs and limits

| Issue | Impact | Workaround |
|---|---|---|
| Preview of many overlapping video layers is below real time on this i3: 1–3 layers 0.9–1.0×, 6 layers with cuts every 2 s 0.37–0.45×. The preview pauses at cuts while it opens the next files. | Preview only. Export is frame-accurate. | Fewer overlapping layers; preview the selected clips only. |
| Export is CPU-bound: the 14-track 720p test rendered at 0.15× real time. Simple one- or two-track timelines are much faster. | Long exports on heavy timelines | Use the Fast preset or Quick Sync |
| The first FFmpeg check after installing took 9–20+ s. Likely cause: antivirus scanning the new 230 MB `ffmpeg.exe` on first run (not confirmed). | The status bar shows "Checking FFmpeg…" for a while, once | None needed |
| Importing many files is sequential (1–2 workers, by design for 4 threads): about 1.5 s per file for probe and thumbnail. Proxies continue in the background. | Large imports take a minute or two | |
| Opening a `.cfproj` that no longer belongs to the library entry it was saved from (e.g. after Save As to another name) re-imports its media under new internal ids. | None for the user; the timeline is identical | |
| SmartScreen warning on install (unsigned) | Users must click More info → Run anyway | Sign the installer |

## Performance on the target laptop (i3-1005G1, UHD graphics)

| Measurement | Result |
|---|---|
| App executable | 5.4 MB (release, LTO, stripped) |
| Full installer | 124 MB (FFmpeg is 441 MB uncompressed) |
| Installed size | about 450 MB with FFmpeg |
| Frontend bundle | 468 KB JS + 35 KB CSS |
| Idle JS heap with a 120-clip project | about 45 MB |
| Timeline with 120 clips | 120 clip elements; building it took 20 ms |
| UI frame rate during playback | median 16.7 ms per frame |
| Import | 63 files in 97 s |
| 720p export, 14 tracks, 20 s | 135 s |

## Install

See [INSTALL.md](INSTALL.md). In short:
1. Run `ClipForge Studio_0.9.0_x64-setup.exe`. If SmartScreen warns, choose More info → Run anyway.
2. It installs for the current user into `%LOCALAPPDATA%\ClipForge Studio`, with a Start menu shortcut.
3. FFmpeg is included. With the lite build, install FFmpeg (`winget install Gyan.FFmpeg`) and press **Check again**.
4. Uninstall from Settings → Apps. Your projects and media stay where they are.
