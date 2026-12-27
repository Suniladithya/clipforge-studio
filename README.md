# ClipForge Studio

A local, offline desktop video editor for Windows 10/11, built with Tauri 2 (Rust) and React + TypeScript.
Everything runs on your machine. Nothing is uploaded and there's no cloud processing.

> **Status: phase 2, media management (v0.1.0).** The workspace UI and a working media library are done:
> import, FFprobe metadata, thumbnails and a SQLite project database. Timeline clips, playback and
> export are **not implemented yet**. Their controls are visibly disabled and say why.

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
| Project | Rename the project, and pick the aspect ratio and frame rate (held in memory for now) |
| Timeline | Add, select and delete tracks. Hide, mute and lock toggles. Zoom. Click or drag the ruler to move the playhead. |

## Prerequisites (Windows)

| Tool | Version used | Install |
|---|---|---|
| Node.js | 24.x (20+ works) | https://nodejs.org |
| Rust (stable, MSVC) | 1.85 or newer, via rustup | `winget install Rustlang.Rustup` |
| MSVC C++ Build Tools | VS 2022 Build Tools, "Desktop development with C++" | `winget install Microsoft.VisualStudio.2022.BuildTools` and add the C++ workload |
| WebView2 Runtime | preinstalled on Windows 10/11 | — |
| **FFmpeg + FFprobe** | on `PATH` (**required** for import) | e.g. `winget install Gyan.FFmpeg` |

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
| `npm run build` | Type-check + production frontend build into `dist/` |
| `npm run app:build` | Optimised release build + NSIS installer in `src-tauri/target/release/bundle/nsis/` |
| `cd src-tauri; cargo test` | Backend tests, including real imports of generated video, image and audio files (needs FFmpeg) |
| `powershell -ExecutionPolicy Bypass -File scripts\make-test-media.ps1` | Creates `test-media/` with sample files in all 12 formats, plus a corrupt file and an unsupported one, for manual testing |

### Where data is stored

| What | Location |
|---|---|
| Project database | `%LOCALAPPDATA%\com.clipforge.studio\clipforge.db` |
| Thumbnails | `%LOCALAPPDATA%\com.clipforge.studio\thumbnails\` (regenerable cache) |
| Your media | Stays exactly where it was. Only its path is stored. |

## Project structure

```
src/                         React frontend (UI only: no direct disk, process or network access)
  app/App.tsx                Composes the workspace regions; holds no logic
  components/ui/             Reusable primitives (Button, Panel, Splitter, SearchInput, Notice, Spinner…)
  components/layout/         EditorLayout: five resizable regions
  features/<area>/           topbar, media-library, preview, inspector, timeline, status-bar
  store/                     Zustand stores: layout (persisted), project, timeline, media, selection
  lib/tauri/                 commands.ts + events.ts: the only IPC boundary to Rust
  types/                     Shared domain types (mirror Rust structs)
src-tauri/                   Rust backend
  src/lib.rs                 Builder, startup (DB, workers), command registration
  src/commands/              Thin #[tauri::command] handlers
  src/services/              FFprobe/FFmpeg runners, media import pipeline
  src/db/                    SQLite connection, migrations, queries
  src/models/                Data types shared by DB, services and commands
  capabilities/default.json  Permissions granted to the main window
scripts/                     Developer scripts (test media generator)
docs/                        Module documentation
```

See [docs/media-module.md](docs/media-module.md) for a file-by-file guide to the media module and its commands.

## Security model

- **Least-privilege capabilities.** The main window gets `core:app`, `core:event` and `core:window` defaults,
  `dialog:allow-open` (the file picker only), and one permission per app command. No `fs`, `shell` or HTTP access.
- **Commands must be allowed explicitly.** `build.rs` declares every app command, so each one needs an `allow-…`
  entry in the capability file before the UI can call it.
- **Thumbnails only.** The asset protocol is enabled for the thumbnails folder and nothing else. The UI can't
  read the database or your media through it.
- **Input validation in Rust.** Imported paths are checked for existence, type (folders are refused) and an
  extension allowlist, then canonicalised. FFmpeg/FFprobe run without a shell, with fixed program names, a hard
  timeout and capped output.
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

## Roadmap (next phases)

1. ~~Media import: file dialog, FFprobe metadata, thumbnails, SQLite media table~~ ✔
2. Project persistence in SQLite (projects, tracks, clips)
3. Clips on the timeline: placing media, move, trim, split, snapping
4. Preview playback using proxy media
5. Export through FFmpeg with progress reporting
