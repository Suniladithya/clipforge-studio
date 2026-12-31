/**
 * Export plans. The timeline is sampled once per output frame by the same
 * evaluator the preview draws from (evaluateFrame), so every keyframe, speed
 * ramp, transition and text animation is resolved here exactly as on screen.
 * Each layer's properties become compressed time series (src/render/series.ts),
 * which the Rust renderer turns into one FFmpeg filter graph: per-frame
 * expressions and commands, not one render per frame.
 *
 * Media is referenced by asset id (Rust resolves the original file). Text and
 * "media offline" cards are rasterised here, by the preview's own code, and sent
 * as PNG (base64).
 */
import type { MediaAsset } from "@/types/media";
import { clipEnd, type Project } from "@/timeline/model";
import { sourceTimeAt } from "@/timeline/speed";
import { TICKS_PER_SECOND } from "@/timeline/time";
import { resolutionFor } from "@/types/project";
import { evaluateFrame } from "./evaluate";
import type { AudioPlan, LayerPlan } from "./plan";
import { drawPlaceholder, OFFLINE_LABEL } from "./placeholder";
import { compress, type Series } from "./series";
import { measureText, rasterizeText } from "./text";

export type { Series } from "./series";

export type ExportSource =
  | {
      kind: "video";
      assetId: number;
      /** Source seconds to show at each frame (frame middle; one knot past the end). */ time: Series;
      /** Plays backwards (time decreases); the backend renders it from a reversed copy. */
      reversed: boolean;
    }
  | { kind: "image"; assetId: number }
  /** PNG images (base64), and from which frame each one shows (first entry = the layer's first frame). */
  | { kind: "raster"; images: string[]; changes: { frame: number; image: number }[] };

export interface ExportLayer {
  /** First output frame and number of consecutive frames the layer is drawn on. */
  start: number;
  count: number;
  source: ExportSource;
  crop: { left: number; top: number; right: number; bottom: number };
  flipH: boolean;
  flipV: boolean;
  cx: Series;
  cy: Series;
  width: Series;
  height: Series;
  rotation: Series;
  opacity: Series;
  gain: [Series, Series, Series];
  contrast: Series;
  brightness: Series;
  /** Row-major 3×3, one series per coefficient. */
  matrix: Series[];
  sharpen: Series;
  blur: Series;
  vignetteAmount: Series;
  vignetteSize: Series;
  /** Glitch strength (0 = off); the pattern is computed from the frame time. */
  glitch: Series;
  visible: { x0: Series; y0: Series; x1: Series; y1: Series };
}

export interface ExportAudio {
  start: number;
  count: number;
  assetId: number;
  channels: number;
  /** Source seconds at each frame's start (one knot past the end). */
  time: Series;
  /** Linear gain (volume, fades). */
  gain: Series;
  /** Plays backwards (time decreases). */
  reversed: boolean;
}

export interface ExportPlan {
  width: number;
  height: number;
  fps: number;
  /** Output frames [start, start + count). */
  start: number;
  count: number;
  /** Bottom to top. */
  layers: ExportLayer[];
  audio: ExportAudio[];
}

export interface PlanOptions {
  width: number;
  height: number;
  fps: number;
  start: number;
  count: number;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

// Compression tolerances, in each property's own units.
const TOL = { px: 0.005, deg: 0.001, unit: 1e-5, fine: 1e-6, time: 1e-7, gain: 1e-4 } as const;

interface LayerTrack {
  key: string;
  clipId: string;
  start: number;
  frames: LayerPlan[];
  /** Index of the track's layer in each frame, for stacking order. */
  order: number;
}

interface AudioTrack {
  key: string;
  start: number;
  frames: AudioPlan[];
}

/** Number of output frames the timeline needs at `fps`. */
export function timelineFrameCount(project: Project, fps: number): number {
  let end = 0;
  for (const c of Object.values(project.clips)) end = Math.max(end, clipEnd(c));
  return Math.ceil(end / (TICKS_PER_SECOND / fps));
}

const series = (frames: readonly LayerPlan[], start: number, tol: number, get: (l: LayerPlan) => number): Series =>
  compress(frames.map(get), start, tol);

async function pngBase64(canvas: HTMLCanvasElement): Promise<string> {
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
  if (!blob) throw new Error("Could not encode an image");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Stacking order of tracks that never contradicts any frame's bottom-to-top order. */
function stackingOrder(tracks: LayerTrack[], edges: Map<LayerTrack, Set<LayerTrack>>): LayerTrack[] {
  const indeg = new Map<LayerTrack, number>(tracks.map((t) => [t, 0]));
  for (const outs of edges.values()) for (const t of outs) indeg.set(t, (indeg.get(t) ?? 0) + 1);
  const byFirst = (a: LayerTrack, b: LayerTrack) => a.start - b.start || a.order - b.order;
  const ready = tracks.filter((t) => indeg.get(t) === 0).sort(byFirst);
  const out: LayerTrack[] = [];
  while (ready.length) {
    const t = ready.shift() as LayerTrack;
    out.push(t);
    for (const n of edges.get(t) ?? []) {
      const d = (indeg.get(n) ?? 0) - 1;
      indeg.set(n, d);
      if (d === 0) {
        ready.push(n);
        ready.sort(byFirst);
      }
    }
  }
  // A cycle can't come from the evaluator; fall back to first appearance.
  return out.length === tracks.length ? out : [...tracks].sort(byFirst);
}

/**
 * Samples output frames [start, start + count) into an export plan. Missing
 * media renders as the preview's "Media offline" card (and is silent).
 */
export async function buildExportPlan(
  project: Project,
  assets: ReadonlyMap<number, MediaAsset>,
  opts: PlanOptions,
): Promise<ExportPlan> {
  const { width: W, height: H, fps, start, count } = opts;
  const tpf = TICKS_PER_SECOND / fps;
  const half = 0.5 / fps;
  const unit = Math.min(W, H) / 1080;
  const ctx = {
    width: W,
    height: H,
    assetSize: (id: number) => {
      const a = assets.get(id);
      return a?.width && a.height ? { width: a.width, height: a.height } : null;
    },
    textSize: measureText,
  };

  const open = new Map<string, LayerTrack>();
  const tracks: LayerTrack[] = [];
  const edges = new Map<LayerTrack, Set<LayerTrack>>();
  const openAudio = new Map<string, AudioTrack>();
  const audioTracks: AudioTrack[] = [];

  for (let i = 0; i < count; i++) {
    const n = start + i;
    if (i % 200 === 199) {
      opts.onProgress?.(i / count);
      await new Promise((r) => setTimeout(r, 0));
      if (opts.signal?.aborted) throw new DOMException("Export cancelled", "AbortError");
    }
    const plan = evaluateFrame(project, n * tpf, ctx);
    let below: LayerTrack | null = null;
    plan.layers.forEach((l, idx) => {
      let tr = open.get(l.key);
      if (!tr || tr.start + tr.frames.length !== n) {
        tr = { key: l.key, clipId: l.clipId, start: n, frames: [], order: idx };
        open.set(l.key, tr);
        tracks.push(tr);
      }
      tr.frames.push(l);
      if (below && below !== tr) {
        let outs = edges.get(below);
        if (!outs) edges.set(below, (outs = new Set()));
        outs.add(tr);
      }
      below = tr;
    });
    for (const a of plan.audio) {
      const asset = assets.get(a.assetId);
      if (!asset || asset.missing || !asset.audioCodec) continue;
      let tr = openAudio.get(a.key);
      if (!tr || tr.start + tr.frames.length !== n) {
        tr = { key: a.key, start: n, frames: [] };
        openAudio.set(a.key, tr);
        audioTracks.push(tr);
      }
      tr.frames.push(a);
    }
  }
  opts.onProgress?.(1);

  const layers: ExportLayer[] = [];
  for (const tr of stackingOrder(tracks, edges)) {
    const first = tr.frames[0] as LayerPlan;
    const s = tr.start;
    const src = first.source;
    let source: ExportSource | null = null;
    const asset = src.kind === "text" ? undefined : assets.get(src.assetId);
    if (src.kind !== "text" && (!asset || asset.missing)) {
      const card = drawPlaceholder(
        OFFLINE_LABEL,
        false,
        asset?.width && asset.height ? asset.width / asset.height : null,
      );
      source = { kind: "raster", images: [await pngBase64(card)], changes: [{ frame: s, image: 0 }] };
    } else if (src.kind === "video") {
      const clip = project.clips[tr.clipId];
      const reversed = clip?.kind === "video" && clip.reversed;
      // Frame middle: half a frame later in the source, or earlier when reversed.
      const mid = reversed ? -half : half;
      const knots = tr.frames.map((l) => Math.max(0, (l.source.kind === "video" ? l.source.time : 0) + mid));
      // One knot past the end gives the speed at the last frame.
      if (clip && clip.kind === "video") {
        const max = clip.sourceDuration !== null ? (clip.sourceDuration - 1) / TICKS_PER_SECOND : Infinity;
        const u = (s + tr.frames.length) * tpf - clip.start;
        knots.push(Math.max(0, Math.min(max, Math.max(0, sourceTimeAt(clip, u) / TICKS_PER_SECOND)) + mid));
      }
      source = { kind: "video", assetId: src.assetId, time: compress(knots, s, TOL.time), reversed };
    } else if (src.kind === "image") {
      source = { kind: "image", assetId: src.assetId };
    } else {
      // Text: one raster per distinct typewriter state (all the same size).
      const images: string[] = [];
      const changes: { frame: number; image: number }[] = [];
      let last = -1;
      for (let k = 0; k < tr.frames.length; k++) {
        const ls = (tr.frames[k] as LayerPlan).source;
        const chars = ls.kind === "text" ? ls.visibleChars : 0;
        if (chars === last) continue;
        last = chars;
        const canvas = document.createElement("canvas");
        rasterizeText(canvas, src.style, chars, unit);
        if (canvas.width < 1 || canvas.height < 1) break;
        changes.push({ frame: s + k, image: images.length });
        images.push(await pngBase64(canvas));
      }
      if (images.length) source = { kind: "raster", images, changes };
    }
    if (!source) continue;

    const f = tr.frames;
    layers.push({
      start: s,
      count: f.length,
      source,
      crop: first.crop,
      flipH: first.flipH,
      flipV: first.flipV,
      cx: series(f, s, TOL.px, (l) => l.cx),
      cy: series(f, s, TOL.px, (l) => l.cy),
      width: series(f, s, TOL.px, (l) => l.width),
      height: series(f, s, TOL.px, (l) => l.height),
      rotation: series(f, s, TOL.deg, (l) => l.rotation),
      opacity: series(f, s, TOL.unit, (l) => l.opacity),
      gain: [0, 1, 2].map((c) => series(f, s, TOL.unit, (l) => l.color.gain[c] as number)) as [Series, Series, Series],
      contrast: series(f, s, TOL.unit, (l) => l.color.contrast),
      brightness: series(f, s, TOL.unit, (l) => l.color.brightness),
      matrix: Array.from({ length: 9 }, (_, c) => series(f, s, TOL.fine, (l) => l.color.matrix[c] as number)),
      sharpen: series(f, s, TOL.unit, (l) => l.sharpen),
      blur: series(f, s, 0.001, (l) => l.blur),
      vignetteAmount: series(f, s, TOL.unit, (l) => l.vignette.amount),
      vignetteSize: series(f, s, TOL.unit, (l) => l.vignette.size),
      glitch: series(f, s, TOL.fine, (l) => l.glitch?.amount ?? 0),
      visible: {
        x0: series(f, s, TOL.fine, (l) => l.visible.x0),
        y0: series(f, s, TOL.fine, (l) => l.visible.y0),
        x1: series(f, s, TOL.fine, (l) => l.visible.x1),
        y1: series(f, s, TOL.fine, (l) => l.visible.y1),
      },
    });
  }

  const audio: ExportAudio[] = [];
  for (const tr of audioTracks) {
    const gains = tr.frames.map((a) => a.gain);
    if (gains.every((g) => g <= 0)) continue;
    const first = tr.frames[0] as AudioPlan;
    const asset = assets.get(first.assetId) as MediaAsset;
    const clip = project.clips[first.clipId];
    const times = tr.frames.map((a) => a.time);
    if (clip && clip.kind !== "text" && clip.kind !== "image") {
      times.push(Math.max(0, sourceTimeAt(clip, (tr.start + tr.frames.length) * tpf - clip.start) / TICKS_PER_SECOND));
    }
    audio.push({
      start: tr.start,
      count: tr.frames.length,
      assetId: first.assetId,
      channels: Math.max(1, asset.audioChannels ?? 2),
      time: compress(times, tr.start, TOL.time),
      gain: compress(gains, tr.start, TOL.gain),
      reversed: !!clip && clip.kind !== "text" && clip.reversed,
    });
  }
  return { width: W, height: H, fps, start, count, layers, audio };
}

/**
 * Plan for the single frame at timeline time `t` (ticks), at the project's
 * frame rate. `context` frames before it are included, so the time-varying
 * machinery is exercised exactly as in a full export (used by the tests).
 */
export async function buildFramePlan(
  project: Project,
  t: number,
  assets: ReadonlyMap<number, MediaAsset>,
  size?: { width: number; height: number },
  context = 0,
): Promise<{ plan: ExportPlan; frame: number }> {
  const out = size ?? resolutionFor(project.settings.aspectRatio);
  const fps = project.settings.frameRate;
  const frame = Math.round(t / (TICKS_PER_SECOND / fps));
  const start = Math.max(0, frame - context);
  const plan = await buildExportPlan(project, assets, {
    width: out.width,
    height: out.height,
    fps,
    start,
    count: frame - start + 1,
  });
  return { plan, frame };
}
