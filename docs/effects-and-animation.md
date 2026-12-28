# Editing tools: adjustments, text, effects, transitions, audio and animation

Phase 5 adds the editing tools. Everything is **non-destructive**: an edit only changes numbers in the project
document (saved to SQLite like every other edit, undoable). Original media are never modified. The preview
(WebGL2) and the final renderer (FFmpeg) both draw from the same evaluated description of a frame, and a parity
test checks that they produce the same pixels.

```
 project document (schema v2)
   clip.params / effects / transitions / crop / flip / audio / text
            │
            ▼
 evaluateFrame(project, t)            src/render/evaluate.ts  (pure, unit-tested)
   keyframes · speed curve · transitions · text animation · effect registry
            │
            ▼  FramePlan: flat list of layers, numbers only (src/render/plan.ts)
   ┌────────┴──────────────────────────┐
   ▼                                   ▼
 WebGL2 preview                      export engine (Rust + FFmpeg)
 src/render/webgl.ts                 src-tauri/src/services/export/
 proxies, every frame                originals, sampled per output frame → MP4 or PNG
```

## Where things live

| File | Responsibility |
|---|---|
| `src/timeline/model.ts` | Schema v2 types: `AnimatedValue` (value + keyframes), `ClipParam`, `Effect`, `Transition`, `Crop`, `AudioSettings`, extended `TextStyle` |
| `src/timeline/params.ts` | The built-in parameters: default, range, step, display unit. Used for clamping, sliders and defaults. |
| `src/timeline/animation.ts` | Keyframe maths: easing, `valueAt` (holds outside the keys), set/add/remove keys, shifting on split |
| `src/timeline/speed.ts` | Speed as a curve: source time = `sourceIn + ∫ speed`, exact per segment (Simpson's rule on each eased segment) |
| `src/timeline/operations.ts` | Pure edit operations: `setParam`, `toggleKeyframe`, `moveKeyframe`, `setKeyframeEasing`, `addEffect`, `moveEffect`, `setTransition`, `updateAudio`, `updateClipProps`, `setSpeed`, `setSpeedRamp`, … |
| `src/timeline/commands.ts` | One undoable command per edit. Slider drags merge into one undo step (`mergeKey`). |
| `src/effects/registry.ts` | **Effect registry**: each effect's parameters (default, range, unit). The inspector builds its controls from it. The evaluator reads defaults from it. |
| `src/render/color.ts` | The colour pipeline, defined once (see below), plus a reference implementation for tests |
| `src/render/evaluate.ts` | Project + time → `FramePlan`. Transitions, text animation, glitch pattern, audio gain. |
| `src/render/text.ts` | Text rasteriser (2D canvas), shared by preview and final render |
| `src/render/webgl.ts` | WebGL2 compositor |
| `src/render/export.ts` | Samples the evaluator into an export plan, for one frame (`render_frame`) or the whole timeline (see [export-pipeline.md](export-pipeline.md)) |
| `src/playback/audioGraph.ts` | Web Audio: element → GainNode (0–200%) → analyser → speakers |
| `src/features/inspector/controls/` | Reusable controls: `ParamControl` (any keyframable value), `EffectCard`, transition, audio, speed and text sections, `KeyframeEditor` |
| `src-tauri/src/models/export.rs` | The export plan and settings, and their validation |
| `src-tauri/src/services/export/` | FFmpeg graph builder, expressions, job runner |
| `src-tauri/src/commands/render.rs` | `render_frame` (PNG bytes) and `export_frame` (native save dialog, then write) |

## The tools

**Inspector tabs** (select one clip): Clip · Video (or Text) · Effects · Audio · Speed · Keys. Which tabs appear
depends on the clip kind.

| Tool | Where | Stored as |
|---|---|---|
| Position X/Y, Scale (resize), Rotation, Opacity | Video → Transform. Fit / Fill frame buttons. Top/Middle/Bottom for text. | `params.x/y` (fraction of the frame from the centre), `scale` (1 = fit), `rotation` (degrees, clockwise), `opacity` |
| Flip | Video → Transform | `flipH`, `flipV` |
| Crop | Video → Crop (left/right/top/bottom, keeps ≥ 5%) | `crop` (fractions of the source) |
| Brightness, Contrast, Saturation, Temperature, Tint, Exposure | Video → Adjust | `params.*` (−1…1; exposure in stops −2…2) |
| Blur, Sharpen, Grayscale, Sepia, Vignette, Glitch, Zoom | Effects → choose type → **Add effect**. Each card: enable, reorder, remove, keyframable parameters. Effects apply in list order. | `effects[]` (`{id, type, enabled, params}`) |
| Fade, Dissolve, Slide, Zoom, Wipe | Effects → Transitions (in / out, duration, direction for slide and wipe) | `transitionIn`, `transitionOut` |
| Text content, font family, size, colour, bold, italic, alignment | Text tab | `text.*` |
| Background box, outline, shadow | Text tab (colours with opacity) | `text.background` (null = off), `outlineColor/Width`, `shadowColor/Blur/X/Y` |
| Text animation | Text tab: in and out, each Fade / Slide / Pop / Typewriter + duration | `text.animIn`, `text.animOut` |
| Volume (0–200%, keyframable), Fade in/out, Mute | Audio tab | `params.volume`, `audio.fadeIn/fadeOut/muted` |
| Audio trimming, multiple audio tracks | Timeline (drag clip edges; + Audio track) | `sourceIn`, `duration` |
| Speed (constant) | Speed tab: slider and 0.25×–4× presets. The clip keeps its content and changes length; it never grows into the next clip. | `params.speed` |
| Speed ramp | Speed tab → Ramp: start and end speed, linear across the clip. Shortened if the source runs out. | `params.speed` with two keyframes |
| Keyframes | ◇ next to every slider (add/remove at the playhead, ◁ ▷ jump between keys, ⟲ removes the animation). Keys tab: lanes per animated value; click to move the playhead, drag a key to retime it, select it to edit value and easing, delete it. | `keyframes[]` on any `AnimatedValue` |

**How keyframing behaves.** A value with no keyframes is constant. Once it has a keyframe, changing it (slider or
number field) adds or updates the keyframe at the playhead. Between two keys the value is interpolated with the
first key's easing (linear, hold, ease in, ease out, ease in-out). Before the first key and after the last, it
holds. Keyframe times are relative to the clip, so moving a clip moves its animation. Splitting a clip keeps the
animation identical on both sides (a boundary key is inserted at the cut). A constant speed change scales
keyframe times so they stay on the same content.

**Transitions.** An in-transition on a clip that starts exactly where another clip on the same track ends blends
*from that clip*: the outgoing clip keeps playing past its end, using its source handle, for the length of the
transition. Otherwise the clip blends from whatever is below it (or black). Fade on two clips dips through
black; Dissolve cross-fades.

## One colour pipeline, two implementations

Per pixel, on straight (not premultiplied) RGB in 0…1, clamped after each stage:

```
stage 1 (per channel):  v' = clamp((v · gain_c − 0.5) · (1 + contrast) + 0.5 + 0.4 · brightness)
                        gain = 2^exposure × temperature/tint channel gains
stage 2 (3×3 matrix):   rgb' = clamp(M · rgb),  M = [colour effects in list order] ∘ saturation
                        (Rec. 709 luma for saturation and grayscale; the classic sepia matrix)
```

| Step | Preview (GLSL, `webgl.ts`) | Export (FFmpeg, `export/graph.rs`) |
|---|---|---|
| crop, flip | texture rectangle (swapped for flips) | `crop`, `hflip`, `vflip` |
| resize | bilinear sampling at the layer's output size | `scale=…:flags=bilinear` |
| stage 1 | fragment shader | `lutrgb` |
| stage 2 | `mat3` uniform | `colorchannelmixer` |
| sharpen | 3×3 kernel pass (centre 1+4a, edges −a) | `convolution` with the same kernel (integers ×1000) |
| blur | separable Gaussian (σ = radius/2 at 1080p, scaled) | `gblur` |
| glitch, vignette, wipe mask | composite shader | one `geq` with the same pixel-centre maths |
| rotation, position | quad corners | `rotate` (transparent fill) + `overlay` at the centre; `perspective` on the four corners when the size animates |
| opacity | multiply | `colorchannelmixer=aa` |

The glitch pattern (15 changes per second, 12 bands) comes from one small hash,
`fract(sin(a·12.9898 + b·78.233 + c·37.719)·43758.5453)`. TypeScript evaluates it for the preview
(`glitchAt`), and the export evaluates the same formula per pixel in `geq`, so only the glitch amount needs to
travel as a series.

**Video frame choice.** Paused, the preview shows the source frame under the middle of the timeline frame
(`sourceFrameMiddle`). The export picks the same frame by stamping each decoded frame with the output frame at
which it starts to show. See [export-pipeline.md](export-pipeline.md#the-ffmpeg-graph).

## Final renderer and "Export frame"

The camera button in the transport bar renders the frame under the playhead at full output resolution, from the
**original** files, and saves a PNG where you choose. It uses the export engine on a few frames of plan (the
frame plus the 6 before it), so a single frame goes through the same graph as a full export.

- The UI sends the evaluated plan: numbers, asset **ids** (Rust looks up the original path in the database; the
  UI never sends a media path) and, for text, PNG bytes from the shared rasteriser.
- Rust validates every number (finite, in range) before it goes into the filter graph. Paths go to `-i`
  arguments, never into the graph string.
- `export_frame` opens the native **save dialog from Rust**, so the window has no file-system or save-dialog
  permission. It only receives the chosen path back for display.

## Tests

- **Unit (Vitest):** keyframes and easing, split invariance of animation, the speed integral (constant, ramp,
  outside the keys), retiming with constant speed and ramps, trimming limits with speed, effects (add, reorder,
  enable, parameters), transitions fitting the clip, audio fade clamping, text style clamping, schema v2
  round-trip, v1 → v2 upgrade, validation. The evaluator: fit, transforms, crop, blur scaling, zoom, every
  transition type, text animation, audio gain (volume, fades, clip/track mute), ramp rate, glitch determinism.
- **Unit (Rust):** stage order in the graph, number formatting (never exponent notation), plan validation, and a
  real FFmpeg render of a solid colour checked against the reference colour formula (±2/255). Export tests are
  listed in [export-pipeline.md](export-pipeline.md#tests).
- **End to end (running app, WebView2 over the debug port):**
  - Parity, 18 checks: for each case the frame is drawn by WebGL, rendered by `render_frame` at the same size,
    and 77 grid points are compared. Cases: plain, all six adjustments, grayscale+sepia, crop+flips,
    transform+opacity, blur, sharpen, vignette, glitch, zoom, eased keyframes, wipe, dissolve with the outgoing
    clip, slide between videos, styled text, 2× speed and a speed ramp (same source frame). Mean differences are
    1–4/255 and the largest single difference is 11/255.
  - Editing UI, 32 checks, with real mouse and keyboard input: sliders, flip and crop, keyframe button and
    interpolation, Add effect, reorder and disable, transitions, volume to 200% and fades, the real audio level
    through Web Audio (200% ≈ 2× the 100% level; mute silences it), the 2× speed preset, dragging and editing
    keyframes in the Keys tab, text styling and typewriter, reload persistence (deep-equal), undo/redo of three
    edits, and Export frame through the native save dialog (a 1920×1080 PNG is written).
  - The phase 3 timeline suite (69 checks) and phase 4 playback suite (46) still pass on the WebGL renderer.

## Performance

- The preview draws with WebGL2 (`powerPreference: "low-power"`). Layers without blur or sharpen are drawn in a
  single pass straight from the video texture. Blur and sharpen add 1–3 passes into pooled framebuffers at the
  layer's size. Text and images are uploaded once and cached. Under 1 ms of draw time per frame here.
- Measured on this 4-thread laptop, playing 720p proxies at ½ preview resolution: about 17% CPU for plain video
  (the Canvas 2D monitor in phase 4 used about 20%), and 19% with blur + vignette + colour + rotation.
- Sliders and the inspector re-render only when their own value changes. Animated controls follow the playhead.
  Static ones don't re-render during playback.
- Final frames take about 0.3–1 s at 960×540. Glitch takes about 2.5 s, because `geq` evaluates an expression
  per pixel.

## Known limits

- Blur and the bilinear resize differ slightly between GPU and FFmpeg (FFmpeg's `gblur` is an IIR approximation,
  and its bilinear downscale averages more pixels). The parity test bounds this (mean ≤ 5/255).
- During a transition from an adjacent clip, only the incoming clip's sound plays.
- Fonts are the installed system fonts. A project opened on a machine without the chosen font falls back to Segoe UI.
- Speed ramps are linear (two keyframes). The model supports more keys and eased segments, but the UI exposes
  only the linear ramp.
