# ClipForge Studio

A local, offline desktop video editor for Windows 10/11, built with Tauri 2 (Rust) and React + TypeScript.
Everything runs on your machine. Nothing is uploaded and there's no cloud processing.

> **Status: foundation (v0.1.0).** The workspace UI, app shell, state management and a secured
> Rust backend are in place. Media import, playback, editing and export are **not implemented
> yet**. Their controls are visibly disabled and say why.

## What works today

| Area | Working now |
|---|---|
| Window | Native Tauri window, starts maximised, minimum size 1120×640, dark background (no white flash) |
| Layout | Top bar, media library, preview monitor, properties inspector, multitrack timeline, status bar |
| Resizing | Drag the splitters (or focus one and use the arrow keys). Double-click resets it. Sizes are saved between launches. The layout button in the top bar resets all of them. |
| Project | Rename the project, and pick the aspect ratio (the monitor reframes) and frame rate (held in memory for now) |
| Timeline | Add, select and delete video/audio tracks. Hide, mute and lock toggles. Zoom with the slider, the buttons or Ctrl + mouse wheel. Click or drag the ruler to move the playhead. |
| Backend | The `get_system_info` command reports the app version and whether FFmpeg/FFprobe are on PATH (shown in the status bar) |

## Prerequisites (Windows)

| Tool | Version used | Install |
|---|---|---|
| Node.js | 24.x (20+ works) | https://nodejs.org |
| Rust (stable, MSVC) | via rustup | `winget install Rustlang.Rustup` |
| MSVC C++ Build Tools | VS 2022 Build Tools, "Desktop development with C++" | `winget install Microsoft.VisualStudio.2022.BuildTools` and add the C++ workload |
| WebView2 Runtime | preinstalled on Windows 10/11 | — |
| FFmpeg + FFprobe | on `PATH` (needed in later phases) | e.g. `winget install Gyan.FFmpeg` |

After installing Rust, open a **new** terminal so `cargo` is on PATH.

## Run locally

```powershell
cd "C:\Users\Aishwarya\Desktop\Rust editing"
npm install
npm run app:dev
```

The first `app:dev` compiles every Rust dependency. On a Core i3 that takes several minutes. Later runs
only rebuild what changed and start in seconds. The React UI hot-reloads when you save a file.

Other scripts:

| Command | What it does |
|---|---|
| `npm run dev` | UI only in a browser at http://localhost:1420. No Rust backend; the status bar says so. |
| `npm run typecheck` | Strict TypeScript check |
| `npm run build` | Type-check + production frontend build into `dist/` |
| `npm run app:build` | Optimised release build + NSIS installer in `src-tauri/target/release/bundle/nsis/` |

## Project structure

```
src/                         React frontend (UI only: no direct disk, process or network access)
  app/App.tsx                Composes the workspace regions; holds no logic
  components/ui/             Reusable primitives: Button, IconButton, Panel, ScrollArea, Splitter,
                             Select, SegmentedControl, Slider, Field, EmptyState, Icon
  components/layout/         EditorLayout: five resizable regions
  features/<area>/           topbar, media-library, preview, inspector, timeline, status-bar
  store/                     Zustand stores: layout (persisted), project, timeline
  lib/tauri/commands.ts      The single typed IPC boundary to Rust
  types/                     Shared domain types (mirrors Rust structs)
src-tauri/                   Rust backend
  src/lib.rs                 Builder + command registration
  src/commands/              Thin #[tauri::command] handlers
  src/services/              Work done by the backend (FFmpeg/FFprobe runners; SQLite later)
  src/error.rs               Serializable AppError
  capabilities/default.json  Permissions granted to the main window
  tauri.conf.json            Window, CSP, bundle settings
```

## Security model

- **Least-privilege capabilities.** The main window gets only `core:app`, `core:event` and
  `core:window` defaults, plus `allow-get-system-info`. No fs, shell, dialog or HTTP plugins are installed.
- **Commands must be allowed explicitly.** `build.rs` declares the app's commands in an app manifest,
  so every new Rust command must also be added to the capability file before the UI can call it.
- **Strict CSP.** Scripts come only from the app itself. No remote origins. `object-src 'none'`. Inline styles are allowed only for
  `style-src`, which React style props need.
- **`freezePrototype`** is on, and `withGlobalTauri` is off: the frontend imports `@tauri-apps/api` explicitly.
- External tools run with fixed program names from Rust, never from strings sent by the UI.

## Performance choices for modest hardware

- Tauri uses the system WebView2, so no bundled Chromium. The UI bundle is about 78 KB gzipped JS.
- No UI kit or icon library. The splitters are written by hand (no extra dependency).
- Splitter drags are batched to one update per animation frame. The panels are memoised so resizing
  re-renders only the layout shell.
- Timeline ruler minor ticks and lane grids are CSS gradients, not DOM nodes.
- The release profile uses `opt-level = "s"`, LTO, a single codegen unit, `panic = "abort"` and stripped symbols.
- Planned: heavy work (probing, thumbnails, proxies, export) runs in FFmpeg child processes on
  background threads. Low-resolution proxy files will be used for playback.

## Roadmap (next phases)

1. Media import: native file dialog, FFprobe metadata, thumbnails, SQLite media table
2. Project persistence in SQLite (projects, tracks, clips)
3. Clips on the timeline: drag and drop, move, trim, split, snapping
4. Preview playback using proxy media
5. Export through FFmpeg with progress reporting
