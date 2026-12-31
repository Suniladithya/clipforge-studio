# Project format (`.cfproj`)

A ClipForge project is one UTF-8 JSON file with the `.cfproj` extension. It holds the whole edit, but **never any
media**: clips refer to the original files by path, and those files are only ever read.

- Written by `src-tauri/src/services/project_file.rs` (`compose`, `write_atomic`) and read back by `parse` and `resolve`.
- The `project` part is produced and validated by `src/timeline/serialize.ts` (`toPayload`, `parsePayload`).
- Types are in `src/timeline/model.ts`.

## Top level

```jsonc
{
  "format": "clipforge-project",   // identifies the file
  "formatVersion": 1,              // file envelope version; newer versions are refused with a clear message
  "app": "ClipForge Studio 0.1.0", // what wrote it (informational)
  "savedAt": "2026-12-31T15:21:23Z",
  "project": { ... },              // the timeline: settings, tracks, clips, markers (below)
  "exportSettings": { ... },       // last export options (below)
  "assets": [ ... ]                // the media files the clips use (below)
}
```

## Time

All times are integer **ticks**, at 600 ticks per second. 600 divides evenly by every supported frame rate
(24, 25, 30, 50, 60), so frame boundaries are exact integers and no rounding error builds up. Clip positions and
lengths sit on the project's frame grid.

## `project` (schema version 3)

| Field | Meaning |
|---|---|
| `schemaVersion` | `3`. Versions 1 and 2 are upgraded on load: `markers` defaults to `[]`, track `subtitles` to `false`, clip `reversed` to `false`. |
| `name` | Project name |
| `settings` | `{ "aspectRatio": "16:9" \| "9:16" \| "1:1" \| "4:5" \| "21:9", "frameRate": 24 \| 25 \| 30 \| 50 \| 60 }` |
| `tracks` | Display order, top to bottom (video tracks above audio tracks). See **Tracks**. |
| `clips` | Map of clip id → clip. See **Clips**. |
| `markers` | `[{ "id", "time" (ticks), "label", "color" }]`, sorted by time. |

### Tracks

```jsonc
{ "id": "…", "kind": "video" | "audio", "name": "Video 1", "height": 64,
  "locked": false,     // locked tracks can't be edited
  "muted": false,      // audio off (any track)
  "hidden": false,     // video tracks: not drawn
  "subtitles": false } // a subtitle track: a video track holding only text clips (the cues)
```

### Clips

Fields shared by every clip:

| Field | Meaning |
|---|---|
| `id`, `trackId`, `name` | Identity and the track it sits on |
| `kind` | `"video"`, `"audio"`, `"image"` or `"text"` |
| `start`, `duration` | **Clip position** on the timeline, in ticks |
| `params` | Built-in values, each `{ "value", "keyframes": [...] }`. Keys: `x`, `y`, `scale`, `rotation`, `opacity`, `brightness`, `contrast`, `saturation`, `temperature`, `tint`, `exposure`, `volume`, `speed`. A missing key means the default. |
| `crop`, `flipH`, `flipV` | Non-destructive crop (fractions cut from each side) and flips |
| `effects` | **Effects**, applied in order: `{ "id", "type": "blur" \| "sharpen" \| "grayscale" \| "sepia" \| "vignette" \| "glitch" \| "zoom", "enabled", "params": { name: { value, keyframes } } }` |
| `transitionIn`, `transitionOut` | **Transitions**: `null` or `{ "id", "type": "fade" \| "dissolve" \| "slide" \| "zoom" \| "wipe", "duration" (ticks), "direction": "left" \| "right" \| "up" \| "down" }` |

**Keyframes** (inside any `params` entry): `{ "time" (ticks from the clip start), "value", "easing": "linear" | "easeIn" | "easeOut" | "easeInOut" | "hold" }`, sorted by time. With fewer than two keyframes, `value` applies to the whole clip. A speed ramp is the `speed` parameter with keyframes.

Media clips (`video`, `audio`, `image`) also have:

| Field | Meaning |
|---|---|
| `assetId` | The entry in `assets` this clip plays |
| `sourceIn` | **Source in point**: ticks into the file shown at the clip's first frame |
| `sourceDuration` | Length of the source in ticks (`null` for still images) |
| `reversed` | Plays backwards. Source time then *decreases* from `sourceIn` along the clip. |
| `audio` | **Audio settings**: `{ "fadeIn", "fadeOut" (ticks), "muted" }`; the level is `params.volume` (0–2, keyframable) |

The **source out point** is not stored, because it follows from the rest. It is `sourceIn` plus (or, if reversed,
minus) the source time the clip covers at its speed: `duration × speed` for a constant speed, the integral of the
speed curve for a ramp. `src/timeline/speed.ts` (`sourceOut`, `sourceRange`) computes it.

Text clips have `text` (content, font, size, colour, bold/italic, alignment, background box, outline, shadow,
in/out animation) instead.

## `exportSettings`

```jsonc
{ "resolution": "720p" | "1080p", "fps": null /* = project rate */ | 24 | 25 | 30 | 50 | 60,
  "videoMbps": null /* = recommended */, "encoder": "x264" | "qsv", "speed": "fast" | "balanced" | "quality",
  "audioBitrate": 192, "sampleRate": 48000 | 44100, "channels": 1 | 2,
  "burnSubtitles": true, "srtSidecar": false }
```

Unknown or invalid values fall back to the defaults (`parseExportOptions` in `src/store/exportStore.ts`).

## `assets` (asset references)

```jsonc
{ "id": 3, "kind": "video" | "audio" | "image",
  "path": "D:\\Footage\\clip.mp4",        // absolute path when saved
  "relativePath": "../Footage/clip.mp4",  // from the project file's folder, "/"-separated; null on another drive
  "fileName": "clip.mp4", "fileSize": 257212,
  "durationSeconds": 12, "width": 640, "height": 360, "frameRate": 30,
  "videoCodec": "h264", "audioCodec": "aac", "audioChannels": 1, "sampleRate": 44100 }
```

When a project is opened, each asset is located in this order:

1. at `path`;
2. at `relativePath` from the project file's folder, so a project folder moved or copied together with its media
   still works. Only plain relative paths are followed, never an absolute path hidden in this field.

A file found this way is added to the project's library. A file not found becomes an **offline** entry that keeps
the saved metadata, its clips show as "Media offline", and the Missing media dialog offers **Locate…** (one file) or
**Search folder…**. Search folder matches files by name, preferring the same size. Library ids can change between
sessions; clips are re-pointed by an id map (`remapAssets`).

## Saving, autosave and recovery

- **Save / Save As** write the file atomically:
  1. write `name.cfproj.tmp`;
  2. flush it to disk;
  3. keep the previous file as `name.cfproj.bak`;
  4. rename the new file into place.

  A crash or a full disk never leaves a half-written project. If the file can't be read, the `.bak` is used and the
  app says so.
- **Working copy:** about 0.4 s after every edit, the same `{project, exportSettings}` payload is stored in the
  app's SQLite database (`projects.document`) with a `dirty` flag ("not yet in the file").
- **Autosave to file:** on by default. Every 1, 2, 5 or 10 minutes (Project settings), a dirty project that has a
  file is saved to it. Closing the window or opening another project also saves it. Untitled projects ask first.
- **Recovery:** the app records that a session is open and clears that on a normal exit. If the app starts and the
  last session didn't end cleanly, and the open project has unsaved edits, it offers to recover them:
  - **Recover** restores the edits and writes them to the project file (the earlier file stays as `.bak`).
  - **Open last saved version** drops them.

## Original media

Nothing in this format, and nothing in the app, writes to the original files. These are kept in the app's own data
folder (`%LOCALAPPDATA%\com.clipforge.studio`), never next to your media:
- thumbnails;
- preview proxies;
- reversed preview copies;
- waveform peaks;
- reversed export intermediates.
