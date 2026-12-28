# Preview and playback engine

The preview monitor shows the **timeline**, not a source file. Every frame is put together from the clips that
are active at the playhead, bottom track to top, the same way export will do it later. This document covers how
that works, how it was tested, and what it can't do yet.

```
            ┌───────────── Rust (background) ─────────────┐
 import ──▶ │ probe + thumbnail ──▶ proxy queue (1 worker) │──▶ %LOCALAPPDATA%\com.clipforge.studio\proxies\
            └──────────────────────────────────────────────┘        │ served by the asset protocol (Range + CORS)
                                                                    ▼
 ┌──────────────────────────── UI (src/playback) ─────────────────────────────────────────────┐
 │ PlaybackClock ──t──▶ compositor.frameAt(project, t) ──▶ layers + audio sources              │
 │      ▲                                   │                                                  │
 │      │ hold / re-anchor                  ▼                                                  │
 │      └──────────── engine.tick (rAF) ── MediaPool (pooled <video>/<audio>) + ImageCache     │
 │                         │                │ seek / play / rate nudges                        │
 │                         ▼                ▼                                                  │
 │              timeline playhead     <canvas> (WebGL2: evaluated FramePlan, see effects doc)  │
 └─────────────────────────────────────────────────────────────────────────────────────────────┘
```

## Preview is separate from final rendering

| | Preview | Final render ("Export frame" now; full export next) |
|---|---|---|
| Reads | **Proxies** in the app cache | The **original** files |
| Decoder | WebView2 (`<video>` / `<audio>` / `<img>`), GPU-assisted | FFmpeg |
| Compositor | WebGL2 in the UI (since phase 5) | An FFmpeg filter graph built from the same evaluated frame plan |
| Goal | Responsive, frame-accurate when paused, in sync when playing | Exact pixels at full quality |

Both read the same project document and follow the same layering rules (`src/playback/compositor.ts` is the
reference for which clip is visible when). Proxies never leave the cache and are never exported.

## Proxies (Rust: `src-tauri/src/services/proxy.rs`)

Every asset gets a proxy once its import finishes:

| Kind | Proxy |
|---|---|
| Video | H.264 (yuv420p, CRF 24, `veryfast`, no B-frames) + AAC stereo 48 kHz in MP4, at most 1280×720 (never upscaled), keyframe every 0.5 s, `+faststart` |
| Audio | AAC stereo 48 kHz in `.m4a` |
| Image | WebP (alpha kept), at most 1920 px on the long side |

Why every file, not only large ones:
- WebView2 can't decode several of the supported formats (AVI/Xvid, many MKV/MOV codecs, PCM in MOV).
- A keyframe every 0.5 s keeps any seek to at most 15 decoded frames at 30 fps.
- 720p keeps decoding cheap when tracks overlap on integrated graphics.
- The UI can only read one folder (`$APPCACHE/proxies/*`). It never gets access to your media folders.

How it runs:
- **One** worker thread, with FFmpeg at `-threads 2`. With the import worker, that's at most two FFmpeg
  processes on a 4-thread CPU.
- Output goes to a `.tmp` file that is renamed when complete, so a half-written proxy is never served.
- Progress: FFmpeg's `-progress pipe:1` is read line by line (`process::run_streaming`) and sent as
  `media://proxy-progress {id, progress}` at most 4 times a second. The media card shows it as a bar. A status
  change sends the usual `media://asset-updated`.
- Removing an asset cancels its encode (the FFmpeg process is killed) and deletes its proxy. Only files inside the
  proxies folder are ever deleted.
- At startup, ready assets with no usable proxy are queued: first run after upgrading, an interrupted encode, or
  a deleted cache.
- A failed proxy shows a **retry** button on the card (`retry_proxy` command).
- Database: migration 3 adds `proxy_status`, `proxy_path` and `proxy_error` to `media_assets`.
- Timeout: 120 s plus 6× the media duration.

Measured on this laptop (4 logical CPUs): an 8 s 1280×720 Xvid AVI re-encodes in **1.6 s (about 5× real time)**.
Busy 720p test patterns come out at about 2.9 MB per 8 s (≈ 20 MB/min). Ordinary footage is usually smaller.

## The engine (`src/playback/`)

| File | Role |
|---|---|
| `compositor.ts` | Pure functions: `frameAt(project, t, solo)` → visual layers (bottom→top) + audio sources with their source media times; `upcomingMediaClips`; `playbackRange`; `containRect`. Unit-tested. |
| `clock.ts` | `PlaybackClock`: master time in ticks from `performance.now()`, speed, `hold()` for stalls. Unit-tested with an injected clock. |
| `mediaPool.ts` | `MediaPool` of reusable `<video>`/`<audio>` elements and an LRU `ImageCache`. |
| `engine.ts` | `PlaybackEngine`: the rAF loop, element sync, drawing through the WebGL2 compositor (`src/render/webgl.ts`), Web Audio gain, playhead write-back. One instance (one monitor). |
| `audioGraph.ts` | Web Audio routing: each element → its GainNode (volume up to 200%, fades, mute) → analyser → speakers. |

### Layering rules

- Video tracks are drawn from the bottom of the list to the top, so the top track ends up on top.
- A clip is active on `[start, start + duration)`. At a cut the incoming clip shows on the exact frame.
- Hidden video tracks are not drawn, but their video clips still play sound. Muted tracks are silent.
- Video clips play their own audio. Audio-track clips play sound only.
- Images and video are fitted "contain" (letterboxed) and centred at scale 1, then positioned, scaled, rotated,
  cropped, flipped, colour-corrected and filtered per clip (see [effects-and-animation.md](effects-and-animation.md)).
  Image alpha is respected.
- Text is rasterised by `src/render/text.ts` (font, background, outline, shadow, alignment). `fontSize` is in
  pixels at 1080p and scales with the canvas.
- **Preview selected clips** (solo button): only the selected clips are drawn and heard, and Play covers just
  their time span. Anything else on the timeline is ignored.

### Time

- `mediaTime = (sourceIn + ∫ speed) / 600`. With speed 1 this is `sourceIn + (t − clip.start)` (see `src/timeline/speed.ts`).
  While playing, each element's `playbackRate` is the transport speed × the clip's speed at that moment.
- **Paused:** the source time under the middle of the timeline frame is snapped to the middle of the source frame
  it falls in (`sourceFrameMiddle`), so floating-point rounding can't land on a neighbouring frame, and the final
  renderer picks the same frame. The canvas waits for pending seeks (`seeked`, max 1.5 s)
  before drawing, so a composite is never half-updated.
- **Playing:** the clock is the master, and elements follow it:
  - drift > 0.15 s → seek;
  - drift 0.02–0.15 s → playbackRate nudged by up to ±10% (inaudible) until caught up.
- **Stall (loading/seeking):** the clock holds (at most 4 s) and every element pauses where it stopped, so none
  runs ahead.
- **Start:** `play()` takes 60–200 ms to actually begin on this hardware. The clock holds while every needed
  element starts (at most 0.6 s), then re-anchors to the slowest one. Without this the clock ran ahead, the
  resulting seeks restarted decoding, and playback stuttered for the first half-second. Found with the trace in
  the test below.
- The playhead is written back each frame, floored to a frame boundary. A playhead change from anywhere else
  (ruler click, arrow keys, Home/End) rebases the clock.
- Playback stops at the end of the timeline, or of the solo range, and leaves the playhead on the last frame.
  Play from the end restarts at the beginning.

### Resources

- Elements are **never created per clip or per cut**. `MediaPool.bindAll()` reuses, in order:
  1. the element that played this clip last frame;
  2. an idle element that already has the same file loaded (a split clip continues on the same decoder);
  3. an empty element, a new one (up to the cap) or the least recently used idle one.
- Caps: 6 `<video>`, 6 `<audio>`, 24 decoded images. Idle elements keep their file loaded for instant returns.
  Beyond the cap, the least recently used are emptied (`src` removed and `load()` called, which frees the decoder).
- Clips starting within the next 1.5 s get an element ahead of time, parked on their first frame. Preloading
  never evicts an element that is in use.
- The engine only draws when something changes (playhead, project, draft edit, a `seeked`/`loadeddata` event,
  settings), or every frame while playing.
- In the tests, the 6-clip test timeline never used more than 2 video elements.

### Controls

| Control | Where |
|---|---|
| Play / pause | Transport button, **Space** |
| Frame step | ◀ ▶ buttons, **← / →** (Shift for 1 s) |
| Seek | Click/drag the ruler, Home/End, ↑/↓ to clip edges |
| Speed | 0.25×, 0.5×, 1×, 1.5×, 2× (transport). Audio keeps its pitch. |
| Preview resolution | Full / ½ / ¼ of the output resolution (canvas size). Default ½. Remembered between launches. |
| Zoom | Fit, or 25/50/100/200% of the output resolution (scrolls when larger). Remembered. |
| Solo | "Preview only the selected clips" button in the monitor header |
| Fullscreen | Monitor fullscreen button. Esc exits. |
| Timecode | `HH:MM:SS:FF` at the left of the transport |

The timeline pages along with the playhead during playback.

## How it was tested

**Unit tests** (`src/playback/__tests__/playback.test.ts`, 11 tests):
- sequential and overlapping layer selection, exclusive clip ends, hidden/muted tracks and solo;
- media-time math, preload selection, playback ranges and contain-fit;
- the clock: speed changes, hold/resume, seek and stop.

**Rust tests** (`services::proxy`, 3 tests): real proxies from generated files.
- A 1920×1080 MPEG-4/PCM MOV becomes H.264/AAC at 1280×720, 30 fps kept, keyframes ≤ 0.5 s apart.
- WAV becomes AAC stereo. A 2400×1200 RGBA PNG becomes a 1920×960 WebP.
- Cancelling mid-encode stops FFmpeg within a second and leaves no files.
- A missing original gives a proxy error.

**End-to-end, in the running app** (WebView2 over the DevTools protocol, real key presses). Test clips from
`scripts/make-test-media.ps1` encode **the frame number in every pixel**: red = `(frame mod 32) × 8`, with green or
blue identifying the clip. Reading canvas pixels tells exactly which source frame of which clip is on screen.

The test timeline:
- V1: A (green, source in 1 s, 0–4 s) → B (blue, 4–8 s) → E (green, 8–12 s);
- V2: a half-transparent red PNG over the A→B cut (2–6 s), D (blue, source in 3 s, 9–11 s) overlapping E, and a
  text clip (12–13 s).

All 46 checks pass:
- exact source frames at 0, 1, 3, 4 (the cut), 5.5, 6, 8.5 and 9.5 s;
- overlay alpha, video-over-video overlap, hide/unhide of V2, the text overlay, and black past the end;
- frame stepping by one frame either way;
- playback rate 1.00× ± 0.01 once running, video drift within ±0.1 s (under 0.02 s settled);
- no backwards frame jumps from three starting points;
- crossing the cut while playing;
- 2× and 0.5× speed, stopping at the end on the last frame, and restarting from the end;
- solo playback range and visibility;
- canvas size per resolution and zoom;
- pooled element counts and no console errors.

The phase 3 timeline suite (69 checks) still passes.

**Measured** in the debug build on this laptop (4 logical CPUs, integrated graphics), with the test timeline at
½ resolution:
- playing used **≈ 20% of total CPU** (two 720p streams plus an overlay), and idle used 0.1%;
- drawing a frame took 9–15 ms;
- warm play starts in 60–90 ms. The first play after launch takes up to 0.6 s (audio device and decoder start-up).

## Performance limitations

- **Proxies come first.** A clip shows "Preparing preview N%" until its proxy is ready. Long or 4K files take a
  while (at about 5× real time for 720p sources, a 1-hour 4K file could take 15+ minutes on an i3).
- **Proxies use disk space**, about 20 MB per minute of busy 720p, in the app cache. Deleting the cache is safe:
  proxies are rebuilt at the next launch.
- **Overlapping video is limited by the decoder.** Each overlapping video clip is a separate 720p decode. Two or
  three play smoothly. More can drop frames on integrated graphics: the clock holds instead of desyncing, so
  playback slows rather than drifting. More than 6 at once reuses pooled elements every frame and won't play
  smoothly. Lowering the preview resolution makes the canvas cheaper but doesn't reduce decoding.
- **Sync accuracy while playing** is about ±1–3 frames (the browser decides exactly when a decoded frame is shown).
  **Paused frames are exact.** Rate nudging keeps sound continuous, so audio may run up to 10% fast or slow for a
  moment while catching up.
- **Audio mixing:** one element per sound source, each through its own Web Audio gain (per-clip volume up to 200%,
  fades and mute). No waveform display yet, and no reverse or J/K/L shuttle.
- **No blend modes** (layers use normal alpha compositing).
- **Preview vs final render.** The preview reads proxies and uses the browser's YUV→RGB conversion. The final
  renderer reads originals. The pixel parity test bounds the difference (mean about 1–4/255 on the test media).
  Text is identical, because both use the same rasteriser.
- **Offline media.** If the original file is missing, the clip shows "Media offline" even when a proxy still
  exists, because export couldn't render it.

## Security

- The asset protocol's scope is exactly `$APPCACHE/thumbnails/*` and `$APPCACHE/proxies/*`.
- The CSP allows media from `asset:`/`http://asset.localhost` only.
- Media elements use `crossOrigin="anonymous"`. Tauri's asset protocol answers with CORS headers for the app's
  own origin, so the canvas stays readable (not tainted) without widening the CSP.
- One new command, `retry_proxy`, has its own `allow-retry-proxy` permission.
- Media elements are routed into Web Audio. That only works because they are CORS-clean, the same reason the
  WebGL textures can be uploaded.
