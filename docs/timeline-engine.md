# Timeline engine (phase 3)

The timeline is split into three layers with one-way dependencies:

```
src/timeline/        Pure engine: data model + edit operations. No React, no stores, no IPC.
      ▲
src/store/           Zustand: the open project, undo history, autosave, view state, selection.
      ▲
src/features/        React UI: timeline panel, pointer gestures, menus, shortcuts, inspector.
```

Every edit is a **command**: a named, pure function `Project -> Project`. The UI never mutates project data. It
builds a command and calls `useProjectStore.getState().execute(command)`, so every edit is undoable, validated
by the same code as the unit tests, and autosaved.

## Timebase: integer ticks

All positions and durations are integers on a **1/600 s** timebase (`src/timeline/time.ts`). 600 is the least common
multiple of the supported frame rates (24, 25, 30, 50, 60), so one frame is always a whole number of ticks:

| fps | ticks per frame |
|---|---|
| 24 | 25 |
| 25 | 24 |
| 30 | 20 |
| 50 | 12 |
| 60 | 10 |

Each operation snaps its result to the project's frame grid. Integer arithmetic means splitting, trimming and moving
any number of times never drifts. One unit test adds 100,000 frames and checks the result exactly. The same sum in
float seconds already goes wrong after 30 frames.

## Data model (`src/timeline/model.ts`)

| Type | Meaning |
|---|---|
| `Project` | `schemaVersion`, `name`, `settings` (aspect ratio, frame rate), ordered `tracks`, `clips` keyed by id |
| `Track` | `video` or `audio`, plus `name`, `height` (px), `muted`, `locked`, `hidden`. Video tracks are always above audio tracks. |
| `Clip` | `MediaClip` (video / audio / image) or `TextClip`. Every clip has `trackId`, `start`, `duration`, `effects`, `transitionIn/Out`. |
| `MediaClip` | `assetId`, `sourceIn` (ticks into the source), `sourceDuration` (null for stills). The source out point is `sourceIn + duration`. |
| `TextClip` | `text` (`content`, `fontSize`, `color`, `bold`) |
| `MediaAsset` | The imported file (shared with the media module, `src/types/media.ts`) |
| `Transition` | `type` (crossfade, dipToBlack, wipeLeft, slideLeft) and `duration` |
| `Effect` | `type` (opacity, volume, brightness, …), `enabled`, `params` of `AnimatedValue` |
| `Keyframe` | Clip-relative `time` in ticks, `value`, `easing`. Split and trim shift and crop keyframes correctly. |

Transitions, effects and keyframes are fully typed, saved, and kept correct across edits. Their editing UI
and rendering arrive with the preview/export phases.

## Edit rules (`src/timeline/operations.ts`)

All operations are pure. They return a new project, or **the same object** when the edit isn't allowed or changes
nothing, and that case is not recorded in the undo history.

| Operation | Behaviour |
|---|---|
| `addClip` | Places a clip and **overwrites** what is under it (cut, trim or remove), as an NLE "overwrite edit" does |
| `insertClipCommand` | Used by "add at playhead" and Text. Uses the first free track, or creates a new one. Never overwrites. |
| `moveClips` | Moves any number of clips by a time delta and a track offset, keeping their relative positions. Overwrites at the destination. Stops at 0. If any clip can't go to the target row (wrong kind or locked), the whole group stays on its own tracks. |
| `trimClip` | Moves one edge. Start trims move `start` and `sourceIn` together. It stops at neighbouring clips (trims never overwrite), at the media's start and end, and at a minimum of 1 frame. Images and text can be extended freely. |
| `splitClips` | Splits at a time. The left part keeps the id. The right part's `sourceIn` = original `sourceIn` + offset. Keyframes are split; the in-transition stays left and the out-transition stays right. |
| `deleteClips`, `duplicateClips` | Duplicates go after the selection, into the first free space on the same track (no overwrite). |
| `addTrack`, `removeTrack`, `updateTrack` | Height is clamped to 32–160 px. Locked tracks can't be removed. |
| `setFrameRate` | Re-aligns every clip to the new grid monotonically, so no overlaps are introduced. |
| `validateProject` | Lists any broken invariant: overlaps, off-grid times, clips past their source, wrong track kind… |

**Locked tracks:** their clips can't be moved, trimmed, split or deleted, and nothing can be dropped onto them.

## Undo / redo (`src/timeline/history.ts`, `commands.ts`)

- `executeCommand` stores the project before and after each command. Projects are immutable and structurally
  shared, so an undo step costs only the objects that changed.
- There are 200 steps. A new edit clears the redo stack.
- Commands with the same `mergeKey` within 1 s merge into one step, so typing in a text clip or renaming the
  project undoes as one step.
- Pointer drags don't create history steps while moving. During a drag the timeline shows a **draft**: the
  command applied to a copy of the project. Releasing commits that exact command once, and Esc cancels it.

## Persistence

- Rust: migration 2 adds `document` and `updated_at` to `projects`. `load_project` and `save_project` live in
  `src-tauri/src/commands/project.rs` and `db/project_repo.rs`. Rust validates size (16 MB cap), JSON shape,
  `schemaVersion` and name.
- UI: `src/timeline/serialize.ts` parses every field and runs `validateProject` before loading. If the saved
  timeline can't be read, you get a warning and an empty timeline, and the saved copy stays until your next edit.
- Autosave runs 400 ms after the last edit. Closing the window waits for the save
  (`core:window:allow-destroy`). The top bar shows Saved / Unsaved changes / Saving… / Save failed.

## UI files (`src/features/timeline/`)

| File | Role |
|---|---|
| `TimelinePanel.tsx` | Scroll container, ruler, track rows, the new-track drop zone, Ctrl+wheel zoom around the pointer, render-window culling |
| `TrackHeader.tsx`, `TrackLane.tsx`, `ClipView.tsx` | Memoised rows and clips. Clips re-render only when their own data changes. |
| `TimeRuler.tsx` | Labels only for the visible window. Click or drag to seek. |
| `TimelineOverlays.tsx` | Playhead (its own render layer), snap guide, marquee box, and the chip shown while dragging from the library |
| `interactions.ts` | Pointer gestures: move, trim, marquee, track resize, drag from the media library |
| `pointerDrag.ts` | Shared drag helper: threshold, Esc to cancel, auto-scroll at the edges |
| `actions.ts` | Split, delete, duplicate, select all, add text or asset at the playhead (used by toolbar, menus and keys) |
| `menus.ts` | Context menus for clips, lanes and track headers |
| `useTimelineShortcuts.ts` | Global keyboard shortcuts (ignored while typing in a field) |
| `geometry.ts`, `snapping.ts` | Client → timeline coordinates and track rows; snap points with binary search |

Dragging uses **pointer events, not HTML5 drag-and-drop**. Tauri's native file drop (`dragDropEnabled`) disables
HTML5 drag events inside the WebView2 page on Windows. Pointer events also give exact control over thresholds,
cancelling and auto-scroll.

## Keyboard shortcuts

| Keys | Action |
|---|---|
| S or Ctrl+B | Split at playhead (the selected clips, or every clip under it) |
| Delete / Backspace | Delete selected clips |
| Ctrl+D | Duplicate selected clips |
| Ctrl+A / Esc | Select all / clear selection (Esc also cancels a drag) |
| Ctrl+Z, Ctrl+Y or Ctrl+Shift+Z | Undo, redo |
| ← / → (Shift: 1 s) | Move the playhead one frame |
| ↑ / ↓, Home / End | Previous / next clip edge, start / end |
| T | Add a text clip at the playhead |
| N, or Alt while dragging | Toggle snapping, or invert it for one drag |
| = / − | Zoom in / out |

The toolbar's keyboard button shows this list in the app.

## Tests

- `npm test` runs 48 Vitest unit tests in `src/timeline/__tests__/`: the timebase, every operation (including
  source in/out after split and trim, overwrite, locked tracks and frame-rate changes), undo/redo/merge/limit,
  snapping, and save/load round-trips with rejection of bad documents.
- `cd src-tauri; cargo test` runs 11 Rust tests, 4 of them new for project save/load validation.
- End-to-end: 69 checks were run in the real app with real mouse and keyboard input over the WebView2 debug
  port. They cover every editing operation, persistence across a reload, and saving on window close. Dev builds expose
  `window.__clipforge` (`src/dev/debugHandle.ts`) for this. Production builds strip it.
