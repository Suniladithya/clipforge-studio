# Export: rendering the timeline to MP4

Phase 6 turns the timeline into a playable MP4 (H.264 video and AAC audio). The export is rendered by FFmpeg
from the **original** media files. It is not a concatenation of sources: every output frame is the same
composition the preview shows, with trims, positions, overlapping tracks, transitions, text, colour, effects,
speed and keyframes included. Every output sample is the same mix the preview plays.

```
 project document
      │
      ▼  evaluateFrame(project, t) for t = 0, 1/fps, 2/fps, …    (the preview's evaluator, unchanged)
 src/render/export.ts  buildExportPlan
      │  groups each clip's layers into "tracks", turns every per-frame number into a
      │  compressed piecewise-linear series, rasterises text (one PNG per distinct state)
      ▼
 ExportPlan (JSON: numbers, asset ids, text PNGs)      ── start_export(token, plan, settings) ──▶  Rust
                                                                                            │
 src-tauri/src/services/export/                                                              ▼
   graph.rs   one FFmpeg filter graph per segment (≤ 16 inputs): video chains, overlays, audio mix
   expr.rs    series → FFmpeg expressions (pwl, inverse, enable ranges)
   mod.rs     job thread: segments → H.264 .mp4 + float .wav each → concat + AAC → rename
      │
      ▼  export://progress (frame, %, speed, ETA)   export://finished (done / cancelled / failed)
 src/store/exportStore.ts → ExportDialog, ExportStatus card, top-bar "Exporting N%"
```

## Why sampling the evaluator

The preview already defines what a frame looks like: `evaluateFrame` resolves keyframes, easing, speed curves,
transitions, text animation, fades and track mutes into plain numbers (`FramePlan`). Export samples it once per
**output** frame, so the export cannot drift from the preview. Any feature added to the evaluator later reaches
export automatically, and the unit and parity tests cover both at once.

Sampling is cheap. A 10-minute 30 fps project is 18,000 evaluations, which take well under a second. The UI
yields every 200 frames, so the dialog stays responsive and the "preparing" stage can be cancelled.

### Tracks and series

A *track* in the plan is one clip's continuous run of visible frames: the clip's key, split on gaps. Each
property (centre x/y, size, rotation, opacity, crop, colour gains, contrast, brightness, the 3×3 colour matrix,
sharpen, blur, vignette, glitch, wipe rectangle, audio gain, source time) becomes a series `{f: frames[], v:
values[]}`. Compression is a linear-time "cone" algorithm within a tolerance per unit (0.005 px, 0.001°, 1e-7 s
of source time, …). A constant becomes one knot, a linear move two, and only real curves keep more. Rust
checks every series (sorted frames, finite values, ranges) before it builds anything.

**Stacking order** is a topological sort of the per-frame orders. During a dissolve, for example, the outgoing
clip stays below the incoming one even though both are on the same track.

**Video source time.** Knots hold the source time at the *middle* of each output frame, which is the time the
paused preview shows. One extra knot past the end gives the speed at the last frame.

## The FFmpeg graph

Per segment, `graph.rs` writes the graph to a script file (`-/filter_complex file`) and runs FFmpeg with the job
folder as its working directory. Paths never appear inside the graph text.

| Stage | Filters | Animated values via |
|---|---|---|
| Canvas | `color=black:size=W×H` over the segment | n/a |
| Video timing | `-ss`/`-t` input window, `settb`, `setpts` = the **inverse** of the source-time curve, `tpad` clone, `fps=…:round=up`, `trim` | expression (piecewise linear, balanced if-tree) |
| Still image | decoded once, static filters applied once, then `loop` | n/a |
| Text / offline card | PNG; several states via an ffconcat list | frame-exact durations |
| Crop, flips | `crop`, `hflip`, `vflip` | constant per track |
| Colour stage 1 | `lutrgb` (exposure, temperature/tint gains, contrast, brightness) | `sendcmd` at frame boundaries |
| Colour stage 2 | `colorchannelmixer` (saturation and colour effects as one matrix; opacity in `aa`) | `sendcmd` |
| Sharpen / blur | `convolution` (same 3×3 kernel as the shader) / `gblur` | `sendcmd` + `enable` ranges |
| Glitch, vignette, wipe | one `geq` with the shader's pixel-centre maths and the same sin-hash | expressions of `T`, `enable` ranges |
| Size and rotation, fixed size | `scale` → `rotate` (constant, or an expression on a diagonal canvas) → `overlay x/y` | `overlay` expressions |
| Size changing over time | `scale` to a working size → `pad` → `perspective sense=destination` with the four corners | per-frame corner expressions |
| Audio, per track | `pan` → `aresample`/`aformat` → `atrim` → `atempo` stages (`asendcmd` for ramps) → `volume` (piecewise expression, per frame) → `apad`/`atrim` to the exact sample count → `adelay` in samples | expression / commands |
| Mix | `anullsrc` base + `amix normalize=0 duration=first` (the preview sums too; no level change) | n/a |
| Output | `scale=out_color_matrix=bt709:out_range=tv,format=yuv420p` (nv12 for Quick Sync), BT.709 tags | n/a |

**Which source frame shows.** Each decoded frame is stamped with the output frame at which the preview starts
showing it, which is the inverse of the source-time curve. `fps` then shows, in every output frame, the latest
frame stamped at or before it. This handles any source frame rate against any output rate, speed changes and
ramps, with no drift over long clips. Both sides use a 2 ms tolerance at frame boundaries (`sourceFrameMiddle`
in `plan.ts`, `SOURCE_FRAME_EPSILON` in `graph.rs`). The tolerance is needed because FFmpeg rounds `-ss`
timestamps to the stream's own timebase (1/15360 s in MP4, 1 ms in MKV), and without it a speed ramp that lands
exactly on a boundary could pick the neighbouring frame.

**Audio sync.** Every clip is cut and delayed in whole samples computed from frame numbers. A clip that starts at
frame *n* starts at sample ⌊n·rate/fps⌋, in the same place as its picture, and the mix is exactly as long as
the video. Audio is rendered as 32-bit float PCM per segment and encoded to AAC once, at the end, so segment
joins add no codec gaps.

## The job

1. **Preparing** (UI, about 2% of the bar): sample the plan; cancellable.
2. **Rendering** (Rust, a background thread with FFmpeg at *below normal* priority, so the editor stays
   responsive): split the timeline into segments of at most 16 inputs, so that many clips never open hundreds of
   files at once. Each segment encodes H.264 video and a WAV. Progress comes from `-progress pipe:1` (frames
   done).
3. **Finalizing** (3%): the concat demuxer joins the segments (video copied, audio encoded to AAC) with
   `+faststart`, writing `<name>.part.mp4` next to the destination, which is renamed when complete.

- **ETA** = frames left ÷ measured speed. It's shown after 5 frames and 1.5 s, when the speed is meaningful.
- **Cancel** kills FFmpeg and removes the scratch folder and the `.part.mp4`. Nothing is left behind, and the
  destination is untouched.
- **Quitting** during an export asks first. On exit, Rust cancels the job and waits up to 5 s for cleanup.
- **Done**: a card with the file size and time, **Show in folder** (Explorer with the file selected), and a
  taskbar flash if the window isn't focused. Failures show FFmpeg's error summary.
- Only one export runs at a time. You can keep editing while it runs, since the plan was taken when it started.

### Settings

| Setting | Values |
|---|---|
| Resolution | 720p or 1080p on the short side, for the project's aspect ratio (1280×720, 1080×1920, 1080×1080, 2520×1080, …) |
| Frame rate | 24, 25, 30, 60, or the project's own rate (50 included) |
| Video bitrate | 0.5–100 Mbit/s. Recommended: 5 (720p), 10 (1080p), ×1.5 above 30 fps. Encoded with VBV (`maxrate` 1.5×, `bufsize` 2×), keyframe every 2 s. |
| Encoder | x264 (software; presets veryfast/fast/medium for Faster/Balanced/Better quality) or Intel Quick Sync (`h264_qsv`), offered only if a probe encode succeeds |
| Audio | AAC 96–320 kbit/s, 44.1/48 kHz, stereo or mono |

The estimated file size uses the bitrates and the duration. Settings are remembered between launches.

### Security

The UI never names a path that FFmpeg writes. `choose_export_destination` opens the save dialog **in Rust** and
returns a one-time token, and `start_export` accepts only that token. Media come in as asset ids, which Rust
resolves from the database. Every number is validated, and text arrives as PNG bytes with the signature
checked. FFmpeg runs without a shell and with a timeout.

## Measured (this laptop: Intel Core i3-1005G1, integrated UHD graphics)

The test project is 10 s long: two videos with a dissolve, a rotated image overlay, a text overlay, a
desaturated clip and music with a fade-in.

| Output | Encoder | Time |
|---|---|---|
| 1280×720, 30 fps, 8 Mbit/s | x264 Balanced | 10–20 s (about real time to 2×) |
| 1920×1080, 30 fps | Quick Sync Balanced | 14 s |
| 1920×1080, 30 fps | x264 Better quality | 22 s |

Per-frame filter cost at 1080p: about 10 ms base, `perspective` +25 ms, `rotate` +20, colour +10, blur +30.
`geq` costs about 120 ms per frame, so glitch, vignette and wipes are the slow effects. They run only on the
frames that use them (`enable` ranges).

## Tests

- **Rust unit tests** (`services/export/tests.rs`, `expr.rs`):
  - Every stage appears in preview order, and animated values become commands and expressions.
  - Invalid plans are refused, and segments respect the input limit.
  - The colour pipeline matches the reference formula on a real render.
  - Warped and fixed placement agree.
  - Frames follow a speed curve (25 fps source, 1× then 2.5×).
  - A real MP4 export has the right stream parameters, and its audio has exact silence and tone levels.
  - Cancelling and quitting leave nothing behind.
  - Expression trees are checked with a small evaluator.
- **Vitest** (`render/__tests__/export.test.ts`):
  - Compression keeps the series within tolerance.
  - Plan building gives the right clip spans and stacking, source time at frame middles, dissolve opacity, music
    fade and per-clip audio, speed, and a different export frame rate.
- **Parity** (running app, 18 cases, `render_frame`): each case is drawn by the WebGL preview and rendered by
  FFmpeg from a 7-frame plan, so it runs through the same series, commands and warps as a full export. 77
  points are compared per case. Mean differences are 0.9–4.3/255, and the 2× and ramped-speed cases pick the
  same source frame.
- **End to end** (running app, 21 checks) on the sample project above (two videos, an image, text, music, a
  dissolve):
  - Open the dialog, then pick the destination in the native Save dialog.
  - Export, with progress always rising and a percentage, ETA and top-bar pill shown.
  - Completion card.
  - `ffprobe` of the result: H.264 1280×720, 30/1, 300 frames; AAC 48 kHz stereo; 10.000 s.
  - Decoded frames vs the preview at 0.9, 2.5, 5.5 and 8.2 s. The trimmed mean difference is 2–4/255, and the
    source frame is the same.
  - The music fades in over 1 s, holds, and stops at 6.005 s (expected 6.000). The video sound runs throughout.
  - Cancelling from the UI leaves no file.
  - No console errors.

## Known limitations

- **MP4/H.264/AAC only**, 8-bit 4:2:0, BT.709, constant frame rate. No 4K, HEVC, ProRes, transparency or
  variable-frame-rate output.
- **Hardware encoding is Intel Quick Sync only.** NVENC and AMF are not offered (the target machine has Intel
  graphics). If Quick Sync fails mid-export, the export fails; it does not fall back to x264.
- **HDR or wide-gamut sources are not tone-mapped.** They are converted as if they were BT.709.
- **The preview plays 720p proxies; export uses originals.** Fine detail and sharpness can differ slightly, but
  composition, timing and colour maths are the same.
- **Text is rasterised by the UI** (the browser's canvas and fonts) at the export size, then handed to FFmpeg
  as PNGs. Text is therefore identical to the preview, but a text clip with a typewriter animation stores one
  image per visible state.
- **Speed ramps in audio** change `atempo` once per output frame, a stepped approximation of the smooth ramp
  (inaudible at 24 fps and above). `atempo` keeps pitch, like the preview.
- **Glitch, vignette and wipe** use `geq`, which is slow (about 120 ms per frame at 1080p) on this CPU.
- **Missing media** export as a "Media offline" card with no sound. The dialog lists the missing files before
  you start. A file that disappears *during* an export makes that export fail.
- **One export at a time.** There is no queue, and progress is shown only in this app's window and taskbar
  (no system notification centre entry).
- **Frame-boundary tolerance:** a source frame shows up to 2 ms early in both preview and export. That's
  invisible, but it's not mathematically exact.
