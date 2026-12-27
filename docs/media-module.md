# Media module (phase 2)

How importing works, and what every file added or changed in this phase does.

## Import flow

```
 Import button ─┐                                   ┌─► FFprobe: metadata (headers only)
 (file picker)  ├─► import_media(paths) ─► validate ─► queue ─► worker ─┤
 Explorer drop ─┘   returns at once with      insert row  (1–2      └─► FFmpeg: thumbnail (seek, 1 frame)
                    "processing" assets       in SQLite   threads)            │
                                                                              ▼
 UI updates card ◄── media://asset-updated event ◄── row marked ready / error in SQLite
```

1. **Validation (Rust, immediate).** Each path must exist, must not be a folder, and must have a supported
   extension. It is then canonicalised and checked for duplicates. Rejected files come back with a reason,
   which the UI shows as a warning notice.
2. **Queueing.** Accepted files become `processing` rows in SQLite and are sent to the worker queue. The
   command returns straight away, so the UI never waits on FFmpeg.
3. **Processing (background threads).** FFprobe extracts the metadata. The worker checks that it fits the
   file type (for example, a `.mp4` must contain a video stream), then makes a thumbnail (videos and images).
   A thumbnail failure doesn't fail the import; the card shows a type icon instead.
4. **Notify.** The row becomes `ready` or `error`, and the `media://asset-updated` event updates that card
   and the progress bar.

When the app starts, anything still `processing` (for example, because the app was closed mid-import) is
queued again.

## Backend commands

| Command | Arguments | Returns | Permission |
|---|---|---|---|
| `import_media` | `paths: string[]` (max 500 per call) | `{ queued: MediaAsset[], rejected: {path, reason}[] }` | `allow-import-media` |
| `list_media` | — | `MediaAsset[]`, newest first, each with a `missing` flag if the original file is gone | `allow-list-media` |
| `remove_media` | `ids: number[]` | — (deletes the DB rows, our thumbnails and proxies, and cancels a running proxy encode; **never** the original files) | `allow-remove-media` |
| `retry_media` | `id: number` | the asset, back in `processing` | `allow-retry-media` |
| `retry_proxy` | `id: number` | the asset, with its preview proxy queued again | `allow-retry-proxy` |

Events:
- `media://asset-updated` carries a full `MediaAsset` each time an asset finishes (ready or error) and when
  its proxy status changes.
- `media://proxy-progress` carries `{ id, progress }` (0–1) while a proxy encodes, at most 4 times a second.

Proxies are covered in [playback-engine.md](playback-engine.md#proxies-rust-src-tauri-src-services-proxy-rs).

## Database

`media_assets` (migration 1 in `src-tauri/src/db/mod.rs`): `id`, `project_id`, `file_path` (unique per project),
`file_name`, `kind` (video/audio/image), `status` (processing/ready/error), `error`, `file_size`,
`duration_seconds`, `width`, `height`, `frame_rate`, `video_codec`, `audio_codec`, `audio_channels`,
`sample_rate`, `thumbnail_path` and `imported_at`. Migration 3 adds `proxy_status` (pending/processing/ready/error),
`proxy_path` and `proxy_error`. A `projects` table holds one default project until
project open/save is built. Migrations are tracked with `PRAGMA user_version`.

## Files: Rust backend (`src-tauri/`)

| File | Purpose |
|---|---|
| `Cargo.toml` | Adds `tauri-plugin-dialog` (file picker), `rusqlite` with `bundled` SQLite, and Tauri's `protocol-asset` feature (serves thumbnails) |
| `build.rs` | Declares the four new commands, so each gets its own permission |
| `tauri.conf.json` | Enables window drag-and-drop, the asset protocol (scoped to `$APPCACHE/thumbnails/*` and `$APPCACHE/proxies/*`) and `asset:` images and media in the CSP |
| `capabilities/default.json` | Grants `dialog:allow-open` and the four media command permissions |
| `src/lib.rs` | Startup: opens the database, starts the import workers, resumes interrupted imports, emits progress events |
| `src/state.rs` | `AppState` (database + import service), shared with commands |
| `src/error.rs` | Adds `Database`, `Io`, `InvalidInput` and `NotFound` error kinds, with conversions |
| `src/models/media.rs` | `MediaAsset`, `MediaKind` (with the extension allowlist), `MediaStatus`, `MediaMetadata`, `ImportResult` |
| `src/db/mod.rs` | SQLite connection (WAL mode), schema migrations, default project |
| `src/db/media_repo.rs` | All `media_assets` queries: insert, get, list, mark ready/error/processing, delete |
| `src/services/process.rs` | Runs FFmpeg/FFprobe: no console window, no shell, timeout + kill, output capped at 8 MB, read on separate threads |
| `src/services/probe.rs` | FFprobe JSON parsing. Ignores embedded cover art in audio files. Counts packets for raw `.aac` files, where FFprobe's bitrate estimate is wrong. Has unit tests. |
| `src/services/thumbnail.rs` | 320 px JPEG thumbnails: seeks before decoding for videos (10% in, at most 5 s), never upscales images |
| `src/services/media_import.rs` | The pipeline: validation, worker threads, processing and removal. Has end-to-end tests with real generated media. |
| `src/commands/media.rs` | The four commands. Each runs on a blocking thread so the UI thread never waits. |

## Files: frontend (`src/`)

| File | Purpose |
|---|---|
| `types/media.ts` | TypeScript mirror of the Rust media types, plus the supported extensions |
| `types/system.ts` | `errorMessage()` turns backend errors into readable text |
| `lib/format.ts` | Formats bytes, durations, frame rates, channels (Mono/Stereo/5.1), sample rates and dates |
| `lib/tauri/commands.ts` | Typed wrappers: `importMedia`, `listMedia`, `removeMedia`, `retryMedia`, `pickMediaFiles` (native picker), `thumbnailUrl` |
| `lib/tauri/events.ts` | `onAssetUpdated` (progress events) and `onFileDrag` (Explorer drag-and-drop) |
| `store/mediaStore.ts` | Library state: assets, batch progress, notices, search and filter, drag state, and actions |
| `store/selectionStore.ts` | One selection across the editor (a track **or** an asset), which drives the inspector |
| `store/timelineStore.ts` | Track selection moved to `selectionStore` |
| `features/media-library/MediaLibraryPanel.tsx` | Panel layout: toolbar, progress, notices, grid, drop overlay |
| `features/media-library/useMediaBridge.ts` | Loads the library and subscribes to backend and drag-and-drop events |
| `features/media-library/MediaToolbar.tsx` | Search box and type filter with counts |
| `features/media-library/ImportProgress.tsx` | "Analysing media: N of M" progress bar |
| `features/media-library/MediaGrid.tsx` | Filtered card grid, plus the empty and no-match states |
| `features/media-library/MediaCard.tsx` | Card with thumbnail, duration, status badges (processing/error/missing) and remove button. The Delete key removes it. |
| `features/media-library/MediaThumbnail.tsx` | Thumbnail through the asset protocol, or a type icon |
| `features/inspector/MediaProperties.tsx` | Full metadata, the error message with Retry, a missing-file warning, and Remove from project |
| `features/inspector/InspectorPanel.tsx` | Shows the project, a track or an asset, depending on the selection |
| `components/ui/SearchInput.tsx`, `Notice.tsx`, `Spinner.tsx` | New reusable primitives. `SegmentedControl` gains custom labels and a small size. |

## Testing

- `cd src-tauri; cargo test`: 7 tests. They generate a real H.264/AAC MP4, PNG, WAV and ADTS AAC with FFmpeg,
  import them through the real pipeline, and check every metadata field, the thumbnails and the notifications.
  They also check that removal keeps the original file, that unsupported, missing, duplicate and folder paths
  are rejected, that corrupt files end in a clean error state, and that the AAC duration is exact.
- `scripts/make-test-media.ps1` generates 15 files covering all 12 formats, plus a corrupt file and an unsupported one, for trying the UI by hand.
