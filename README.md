# ClipForge Studio

A local, offline desktop video editor for Windows 10/11, built with Tauri 2 (Rust) and React + TypeScript.
Everything runs on your machine. Nothing is uploaded and there's no cloud processing.

> **Status: phase 8, release packaging (v0.9.0, beta).** Every planned feature is in place and covered by tests, but
> the app hasn't been tested on a clean Windows install yet. See the [testing report](docs/TESTING-REPORT.md) for
> what works, what's missing and the known limits.
> - **Install:** [docs/INSTALL.md](docs/INSTALL.md) (install and use) · **Build a release:** [docs/RELEASE.md](docs/RELEASE.md)
> - **Licenses:** [docs/THIRD-PARTY-NOTICES.md](docs/THIRD-PARTY-NOTICES.md)
> - **Project file format:** [docs/project-format.md](docs/project-format.md)

## What works today

| Area | Working now |
|---|---|
| Window | Native Tauri window, starts maximised, minimum size 1120×640, dark background (no white flash) |
| Layout | Top bar, media library, preview monitor, properties inspector, multitrack timeline, status bar |
| Resizing | Drag the splitters (or focus one and use the arrow keys). Double-click resets it. Sizes are saved between launches. |
| **Media import** | The Import button (native file picker) or drag-and-drop from Explorer. Video: MP4, MOV, MKV, AVI, WEBM. Audio: MP3, WAV, AAC. Images: PNG, JPG, JPEG, WEBP. |
| **Metadata** | Read with FFprobe: duration, resolution, frame rate, video and audio codec, file size, audio channels and sample rate |
| **Thumbnails** | Made by FFmpeg in the background: a frame from 10% into each video, and a downscaled preview of each image |
| **Library** | Search by name, filter by type (with counts), live import progress, per-file errors with Retry, "missing file" detection, and a detailed inspector |
| **Remove** | Removes an asset from the project (trash button, the Delete key or the inspector). **Original files are never modified or deleted.** |
| **Database** | Assets are stored in SQLite and reload when the app starts. Imports interrupted by closing the app resume automatically. |
| Project | Rename the project, and pick the aspect ratio and frame rate (changing the frame rate re-aligns clips to the new frame grid) |
| **Timeline clips** | Drag media from the library onto a track, or below the last track to create a new one. A double-click or the **+** on a card adds it at the playhead. Video, audio, image and **text** clips are supported. |
| **Editing** | Move clips, including between tracks. Trim either end. **Split** at the playhead. Delete, duplicate. Every edit updates the clip's source in/out points. Dropping onto other clips overwrites them, as in other NLEs. |
| **Selection** | Click, Ctrl/Shift+click, drag a box on empty space, or Ctrl+A. Right-click a clip, lane or track header for a context menu. |
| **Snapping** | Clip edges snap to other clip edges, the playhead and 0 (magnet button or **N**; hold **Alt** while dragging to invert) |
| **Tracks** | Multiple video and audio tracks. Lock, mute, hide. Drag a header's bottom edge to change its height. |
| **Undo / redo** | Every edit, including track changes and settings, via Ctrl+Z / Ctrl+Y or the top-bar buttons (200 steps) |
| **Project files** | **File** menu: New (blank or from a template), Open, Open recent, Save (Ctrl+S), Save As (Ctrl+Shift+S), Save as template, Revert. A project is one `.cfproj` JSON file ([format](docs/project-format.md)) with settings, tracks, clips, source in/out, effects, transitions, keyframes, audio, markers, export settings and media references (absolute and relative paths). Saves are atomic, and the previous version is kept as `.bak`. |
| **Autosave & recovery** | Every edit goes to a working copy in SQLite within 0.4 s. The project file autosaves every 1–10 min (Project settings) and on close. After a crash or power loss, the next launch offers to **recover** the unsaved edits and writes them to the file. |
| **Missing media** | When a project opens, moved or deleted files are listed. **Locate…** a file, or **Search folder…** to relink everything by name. Clips show "Offline" until then. A project folder moved together with its media is found automatically. |
| **Templates** | Nine built-in templates (landscape 30/60 fps, vertical short, square, portrait, cinematic 21:9, broadcast 25 fps, subtitled video, podcast), plus your own via "Save as template" (settings, tracks, text, no media) |
| **Subtitles** | A **Subtitles** tab: subtitle tracks, a cue list with typed start/end times and text, add at the playhead, track-wide style (size, position, colour, box, bold, outline). **Import / export SRT** (UTF-8, UTF-16, Windows-1252). Export burns them in or writes an `.srt` next to the video. |
| **Waveforms** | Audio waveforms on audio and video clips, following trims, speed, ramps, reverse and volume (decoded once at low priority and cached) |
| **Reverse** | Reverse any video or audio clip (inspector Speed section or right-click). The preview uses a reversed proxy made in the background. Export reverses from the original file, frame-exact. |
| **Markers** | **M** adds a marker at the playhead; Shift+↑/↓ jumps between them. Drag to move, double-click to rename, right-click for colour or delete. Clips snap to markers. |
| Navigation | Zoom (slider, = / −, Ctrl+wheel around the pointer, zoom to fit). Horizontal scrolling, auto-scroll while dragging. Playhead via ruler, arrow keys, Home/End and ↑/↓ to clip edges. |
| **Proxies** | Every import gets a preview copy in the background (720p H.264/AAC, AAC audio, WebP images), with a progress bar on the card and Retry on failure. Originals are untouched and are what export will use. |
| **Preview** | Shows the actual timeline: every track composited bottom to top, image alpha, text overlays, hidden/muted tracks. Exact frame when paused, including at cuts. |
| **Playback** | Play/pause (**Space**), frame step (← / →), seek anywhere, speed 0.25×–2×, stops at the end. The playhead and timecode follow, and the timeline pages along. |
| **Monitor** | Preview resolution Full / ½ / ¼, zoom Fit or 25–200%, fullscreen, and "preview only the selected clips" (solo). |
| **Adjust** | Brightness, contrast, saturation, temperature, tint, exposure, opacity. Crop, rotate, resize (scale, Fit, Fill frame), flip, position. All keyframable except crop and flip. |
| **Text** | Font family (system fonts), size, colour, bold/italic, alignment, position presets, background box, outline, shadow, and in/out animation (fade, slide, pop, typewriter) |
| **Effects** | Blur, sharpen, grayscale, sepia, vignette, glitch, zoom (push-in/pull-out). Stack them, reorder them, switch them off. Their parameters are keyframable. |
| **Transitions** | Fade, dissolve, slide, zoom, wipe, at the start and end of any clip, with direction and length. Between adjacent clips the outgoing clip keeps playing. |
| **Audio** | Volume 0–200% (keyframable), fade in/out, per-clip mute, trimming on the timeline, multiple audio tracks |
| **Animation** | Keyframes on position, scale, rotation, opacity and every other value: ◇ next to each slider, plus a Keys tab to retime, re-value, ease or delete keys. Constant speed (0.1×–4×) and linear speed ramps. |
| **Export video** | **Export** (top right) renders the whole timeline to MP4 from the original files: H.264 video, AAC audio, 720p or 1080p for any aspect ratio, 24/25/30/60 fps (or the project's), video bitrate (with a recommendation and size estimate), audio bitrate / sample rate / channels, x264 or Intel Quick Sync. Progress %, speed and time left, Cancel, keep editing while it runs, then "Show in folder". Missing media are listed first and export as an "offline" card. How it works: [docs/export-pipeline.md](docs/export-pipeline.md). |
| **Export frame** | The camera button renders the frame under the playhead at full resolution from the original files (FFmpeg) and saves a PNG |

## Prerequisites (Windows)

| Tool | Version used | Install |
|---|---|---|
| Node.js | 24.x (20+ works) | https://nodejs.org |
| Rust (stable, MSVC) | 1.85 or newer, via rustup | `winget install Rustlang.Rustup` |
| MSVC C++ Build Tools | VS 2022 Build Tools, "Desktop development with C++" | `winget install Microsoft.VisualStudio.2022.BuildTools` and add the C++ workload |
| WebView2 Runtime | preinstalled on Windows 10/11 | — |
| **FFmpeg + FFprobe** | **required** for import, proxies and export. Found on `PATH`, in winget/Chocolatey/Scoop folders or `C:\ffmpeg\bin`; bundled by the full installer | e.g. `winget install Gyan.FFmpeg` |

After installing Rust, open a **new** terminal so `cargo` is on PATH.

## Run locally

```powershell
cd "C:\Users\Aishwarya\Desktop\Rust editing"
npm install
npm run app:dev
```

The first `app:dev` compiles every Rust dependency, including SQLite. On a Core i3 that takes several minutes.
Later runs only rebuild what changed. The React UI hot-reloads when you save a file.

| Command | What it does |
|---|---|
| `npm run app:dev` | Runs the desktop app (Rust backend + UI) in development mode |
| `npm run dev` | UI only in a browser at http://localhost:1420. No backend, so import is disabled there. |
| `npm run typecheck` | Strict TypeScript check |
| `npm test` | Unit tests (Vitest): every timeline edit operation, undo/redo, snapping, save/load, plus the playback compositor and clock |
| `npm run build` | Type-check + production frontend build into `dist/` |
| `npm run app:build` | Optimised release build + NSIS installer (lite: uses the PC's FFmpeg) in `src-tauri/target/release/bundle/nsis/` |
| `npm run app:build:full` | Same, with FFmpeg bundled. Run `scripts\bundle-ffmpeg.ps1` first ([RELEASE.md](docs/RELEASE.md)) |
| `cd src-tauri; cargo test` | Backend tests, including real imports and real proxy encodes of generated video, image and audio files (needs FFmpeg) |
| `powershell -ExecutionPolicy Bypass -File scripts\make-test-media.ps1` | Creates `test-media/` with sample files in all 12 formats, a corrupt file and an unsupported one, plus frame-counter clips and an alpha overlay for checking playback |

### Where data is stored

| What | Location |
|---|---|
| Project database | `%LOCALAPPDATA%\com.clipforge.studio\clipforge.db` |
| Thumbnails | `%LOCALAPPDATA%\com.clipforge.studio\thumbnails\` (regenerable cache) |
| Preview proxies | `%LOCALAPPDATA%\com.clipforge.studio\proxies\` (regenerable cache, about 20 MB per minute of busy 720p; rebuilt at launch if deleted) |
| Project files | Wherever you save them (`.cfproj`, plus `.cfproj.bak` with the previous version) |
| Working copy and recovery data | In `clipforge.db` (unsaved edits, recent projects, templates) |
| Waveforms | `%LOCALAPPDATA%\com.clipforge.studio\waveforms\` (regenerable cache); reversed preview copies sit with the proxies |
| Your media | Stays exactly where it was. Only its path is stored. |

## Project structure

```
src/                         React frontend (UI only: no direct disk, process or network access)
  app/App.tsx                Composes the workspace regions; holds no logic
  components/ui/             Reusable primitives (Button, Panel, Splitter, SearchInput, Notice, Spinner…)
  components/layout/         EditorLayout: five resizable regions
  features/<area>/           topbar, media-library, preview, inspector, timeline, status-bar, export
  timeline/                  Timeline engine: data model, integer timebase, pure edit operations,
                             commands + undo history, snapping, (de)serialisation. No React. Unit-tested.
  playback/                  Preview engine: compositor (pure, tested), master clock, media element pool,
                             sync loop, Web Audio gain graph
  render/                    Frame evaluation (keyframes, speed, transitions → FramePlan; pure, tested),
                             colour pipeline, text rasteriser, WebGL2 compositor, export plan sampling
  effects/                   Effect registry: parameters, ranges and defaults of every effect
  store/                     Zustand stores: project (document + history + autosave), timeline (view:
                             zoom, playhead, drag preview), playback (transport + monitor prefs), media,
                             selection, layout (persisted), export (job, progress, persisted settings)
  lib/tauri/                 commands.ts + events.ts: the only IPC boundary to Rust
  types/                     Shared domain types (mirror Rust structs)
src-tauri/                   Rust backend
  src/lib.rs                 Builder, startup (DB, workers), command registration
  src/commands/              Thin #[tauri::command] handlers
  src/services/              FFprobe/FFmpeg runners, media import pipeline, preview proxy queue, export engine
  src/db/                    SQLite connection, migrations, queries
  src/models/                Data types shared by DB, services and commands
  capabilities/default.json  Permissions granted to the main window
scripts/                     Developer scripts (test media generator)
docs/                        Module documentation
```

File-by-file guides:
- [docs/media-module.md](docs/media-module.md): the media module and its commands
- [docs/timeline-engine.md](docs/timeline-engine.md): the timeline engine, timebase, edit rules, undo and shortcuts
- [docs/playback-engine.md](docs/playback-engine.md): preview/playback architecture, proxies, sync, testing and performance limits
- [docs/effects-and-animation.md](docs/effects-and-animation.md): editing tools, keyframes, speed, the shared colour pipeline and the parity tests
- [docs/export-pipeline.md](docs/export-pipeline.md): the export engine (filter graphs, timing, audio, progress), measurements and known limitations

## Security model

- **Least-privilege capabilities.** The main window gets `core:app`, `core:event` and `core:window` defaults,
  `core:window:allow-destroy` (so the window can finish saving before it closes), `dialog:allow-open` (the file
  picker only), `dialog:allow-ask` (the "quit during export?" question), and one permission per app command. No `fs`, `shell` or HTTP access.
- **Project documents are validated twice.** Rust checks size (16 MB cap), JSON shape and name before storing. The
  UI parses every field and checks the timeline invariants (no overlaps, frame-aligned, inside the source) before
  loading. A damaged document is never half-loaded.
- **Commands must be allowed explicitly.** `build.rs` declares every app command, so each one needs an `allow-…`
  entry in the capability file before the UI can call it.
- **Generated files only.** The asset protocol is enabled for the thumbnails and proxies folders and nothing
  else. The UI can't read the database or your media through it. The CSP allows media only from that protocol.
- **Input validation in Rust.** Imported paths are checked for existence, type (folders are refused) and an
  extension allowlist, then canonicalised. FFmpeg/FFprobe run without a shell, with fixed program names, a hard
  timeout and capped output.
- **Rendering takes ids, not paths.** `render_frame`, `export_frame` and `start_export` receive an evaluated
  plan: numbers, media asset ids (Rust looks up the original file) and text as PNG bytes. Every number is
  validated before it enters the FFmpeg filter graph. Save dialogs open from Rust. For video export the UI gets
  back only a one-time token for the chosen file, so the window still has no save-dialog or file-system
  permission and can't direct FFmpeg to write anywhere else.
- **Strict CSP**, `freezePrototype` on, and `withGlobalTauri` off.

## Performance choices for modest hardware

- Import returns instantly. Probing and thumbnails run on 1 background worker (2 on CPUs with more than 4 threads),
  and FFmpeg is limited to 2 threads, so the editor stays responsive during big imports.
- Files are never loaded into memory. FFprobe reads headers. Thumbnails seek *before* decoding (`-ss` before
  `-i`), so only a few frames are decoded even in multi-gigabyte videos.
- Thumbnails are small JPEGs (320 px wide). The UI never loads full-size images. Cards use lazy image decoding
  and `content-visibility`, so large libraries stay cheap to render.
- SQLite runs in WAL mode, and the database lock is never held while FFmpeg works.
- Measured with 13 assets loaded: the Rust backend uses about 30 MB and almost no CPU when idle.
- The timeline renders only the clips near the visible area. With 1,006 clips, 20 clip elements were in the DOM.
  Clips are memoised and the project is structurally shared, so an edit re-renders only the clips it changed.
  The playhead is its own layer and moving it doesn't re-render tracks.
- Preview plays small proxies, not the originals, from a fixed pool of reusable media elements (never created per
  clip). It draws only when something changes, or every frame while playing, with WebGL2 (one pass per plain
  layer; blur and sharpen add passes at the layer's size). Measured on this 4-thread CPU at ½ resolution: about
  17% playing 720p video, 19% with blur, vignette, colour and rotation, 0.1% idle. Limits are in
  [docs/playback-engine.md](docs/playback-engine.md#performance-limitations).
- Integer time math, and one copy of the clip map per edit. Dragging 50 selected clips in a 1,000-clip project costs
  about 3 ms of engine work per frame on this laptop.

## Roadmap (next phases)

1. ~~Media import: file dialog, FFprobe metadata, thumbnails, SQLite media table~~ ✔
2. ~~Timeline engine: tracks, clips, move/trim/split, snapping, undo/redo, autosave in SQLite~~ ✔
3. ~~Preview playback using proxy media (includes rendering text clips)~~ ✔
4. ~~Editing tools: adjustments, text, effects, transitions, audio, keyframes, speed; final frame renderer~~ ✔
5. ~~Export through FFmpeg with progress reporting~~ ✔
6. ~~Project files, autosave and recovery, relinking, templates, subtitles/SRT, waveforms, reverse, markers~~ ✔
7. ~~Release: FFmpeg locator and bundling, cache cleanup, stress tests, Windows installer, docs~~ ✔ (beta)
8. Next: test on a clean Windows install, choose a license, sign the installer, publish FFmpeg's source with the full installer
