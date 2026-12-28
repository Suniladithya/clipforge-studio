/**
 * Evaluates the project at one timeline time into a FramePlan. Pure: all
 * environment-dependent facts (asset picture sizes, text measurement) are
 * injected, so this runs in tests and produces the same numbers for the
 * preview and the final renderer.
 */
import { EFFECTS } from "@/effects/registry";
import { frameAt, type Solo } from "@/playback/compositor";
import { ease, valueAt } from "@/timeline/animation";
import { type Clip, type ClipParam, clipEnd, isMediaClip, type MediaClip, type TextClip, type TextStyle, type Transition } from "@/timeline/model";
import { clipsOnTrack } from "@/timeline/operations";
import { CLIP_PARAMS } from "@/timeline/params";
import { sourceTimeAt, speedAt } from "@/timeline/speed";
import { TICKS_PER_SECOND } from "@/timeline/time";
import type { Project } from "@/timeline/model";
import { type Mat3, colorOps, grayscaleMatrix, sepiaMatrix } from "./color";
import { type AudioPlan, FULL, type FramePlan, type LayerPlan, type LayerSource, type Rect01 } from "./plan";

export interface EvalContext {
  width: number;
  height: number;
  /** Natural picture size of an asset, or null when unknown (then the frame size is assumed). */
  assetSize(assetId: number): { width: number; height: number } | null;
  /** Text block size in output pixels; `scale` = output short side / 1080. */
  textSize(style: TextStyle, visibleChars: number, scale: number): { width: number; height: number };
  solo?: Solo;
}

const GLITCH_BANDS = 12;
const GLITCH_RATE = 15; // pattern changes per second

/**
 * Deterministic hash → [0, 1): the classic shader hash, fract(sin(x)·43758.5453).
 * Written with only sin/floor so the FFmpeg export computes it per pixel with
 * the same formula (src-tauri/src/services/export/graph.rs, `glitch`).
 */
export function hash01(a: number, b: number, c: number): number {
  const x = Math.sin(a * 12.9898 + b * 78.233 + c * 37.719) * 43758.5453;
  return x - Math.floor(x);
}

/** Pattern step at timeline time t (ticks); the epsilon keeps exact boundaries stable across implementations. */
export const glitchStep = (t: number): number => Math.floor((t / TICKS_PER_SECOND) * GLITCH_RATE + 1e-6);

export function glitchAt(amount: number, t: number): { amount: number; bands: number[]; split: number } | null {
  if (amount <= 0) return null;
  const seed = glitchStep(t);
  const bands: number[] = [];
  for (let i = 0; i < GLITCH_BANDS; i++) {
    const hit = hash01(seed, i, 2) < amount * 0.7;
    bands.push(hit ? (hash01(seed, i, 1) - 0.5) * 0.16 * amount : 0);
  }
  const split = 0.012 * amount * (hash01(seed, 99, 3) > 0.3 ? 1 : 0.3);
  return { amount, bands, split };
}

interface Mods {
  dx: number;
  dy: number;
  scale: number;
  opacity: number;
  visible: Rect01;
}
const NO_MODS: Mods = { dx: 0, dy: 0, scale: 1, opacity: 1, visible: FULL };

const DIR = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] } as const;

/** Incoming side of a transition, progress p 0→1. `adjacent`: there is an outgoing clip. */
function incoming(tr: Transition, p: number, adjacent: boolean, W: number, H: number): Mods {
  const [vx, vy] = DIR[tr.direction];
  switch (tr.type) {
    case "fade":
      return { ...NO_MODS, opacity: adjacent ? Math.max(0, 2 * p - 1) : p };
    case "dissolve":
      return { ...NO_MODS, opacity: p };
    case "slide":
      return { ...NO_MODS, dx: -vx * (1 - p) * W, dy: -vy * (1 - p) * H };
    case "zoom":
      return { ...NO_MODS, scale: 0.5 + 0.5 * p, opacity: p };
    case "wipe": {
      // The edge moves in the direction of travel, revealing the clip behind it.
      const v = { ...FULL };
      if (tr.direction === "left") v.x0 = 1 - p;
      if (tr.direction === "right") v.x1 = p;
      if (tr.direction === "up") v.y0 = 1 - p;
      if (tr.direction === "down") v.y1 = p;
      return { ...NO_MODS, visible: v };
    }
  }
}

/** Outgoing clip of a two-clip transition, progress p 0→1. */
function outgoingOf(tr: Transition, p: number, W: number, H: number): Mods {
  const [vx, vy] = DIR[tr.direction];
  switch (tr.type) {
    case "fade":
      return { ...NO_MODS, opacity: Math.max(0, 1 - 2 * p) };
    case "dissolve":
    case "wipe":
      return NO_MODS;
    case "slide":
      return { ...NO_MODS, dx: vx * p * W, dy: vy * p * H };
    case "zoom":
      return { ...NO_MODS, scale: 1 + p, opacity: 1 - p };
  }
}

/** A clip's own transitionOut (to transparent), q = remaining fraction 1→0. */
function exiting(tr: Transition, q: number, W: number, H: number): Mods {
  const [vx, vy] = DIR[tr.direction];
  switch (tr.type) {
    case "fade":
    case "dissolve":
      return { ...NO_MODS, opacity: q };
    case "slide":
      return { ...NO_MODS, dx: vx * (1 - q) * W, dy: vy * (1 - q) * H };
    case "zoom":
      return { ...NO_MODS, scale: 0.5 + 0.5 * q, opacity: q };
    case "wipe": {
      const v = { ...FULL };
      if (tr.direction === "left") v.x1 = q;
      if (tr.direction === "right") v.x0 = 1 - q;
      if (tr.direction === "up") v.y1 = q;
      if (tr.direction === "down") v.y0 = 1 - q;
      return { ...NO_MODS, visible: v };
    }
  }
}

const combine = (a: Mods, b: Mods): Mods => ({
  dx: a.dx + b.dx,
  dy: a.dy + b.dy,
  scale: a.scale * b.scale,
  opacity: a.opacity * b.opacity,
  visible: { x0: Math.max(a.visible.x0, b.visible.x0), y0: Math.max(a.visible.y0, b.visible.y0), x1: Math.min(a.visible.x1, b.visible.x1), y1: Math.min(a.visible.y1, b.visible.y1) },
});

function param(c: Clip, name: ClipParam, u: number): number {
  const av = c.params[name];
  return av ? valueAt(av, u) : CLIP_PARAMS[name].default;
}

/** Text in/out animation at clip time u. */
function textAnimation(c: TextClip, u: number, H: number): { mods: Mods; chars: number } {
  const len = [...c.text.content].length;
  let mods = NO_MODS;
  let chars = len;
  const apply = (type: TextClip["text"]["animIn"]["type"], e: number, dir: 1 | -1) => {
    switch (type) {
      case "none":
        return;
      case "fade":
        mods = combine(mods, { ...NO_MODS, opacity: e });
        return;
      case "slideUp":
        mods = combine(mods, { ...NO_MODS, dy: dir * (1 - e) * 0.08 * H, opacity: e });
        return;
      case "pop":
        mods = combine(mods, { ...NO_MODS, scale: 0.5 + 0.5 * e, opacity: Math.min(1, 2 * e) });
        return;
      case "typewriter":
        chars = Math.min(chars, Math.floor(len * e));
        return;
    }
  };
  const { animIn, animOut } = c.text;
  if (animIn.type !== "none" && animIn.duration > 0 && u < animIn.duration) {
    const x = u / animIn.duration;
    apply(animIn.type, animIn.type === "typewriter" ? x : ease("easeOut", x), 1);
  }
  if (animOut.type !== "none" && animOut.duration > 0 && u > c.duration - animOut.duration) {
    const x = (c.duration - u) / animOut.duration;
    apply(animOut.type, animOut.type === "typewriter" ? x : ease("easeOut", x), -1);
  }
  return { mods, chars };
}

function layerFor(c: Clip, u: number, t: number, mods: Mods, key: string, ctx: EvalContext): LayerPlan | null {
  const W = ctx.width;
  const H = ctx.height;
  const unit = Math.min(W, H) / 1080;

  // Effects, in list order.
  const colorFx: Mat3[] = [];
  let sharpen = 0;
  let blurSq = 0;
  let vignette = { amount: 0, size: 1 };
  let glitch = 0;
  let zoom = 1;
  for (const e of c.effects) {
    if (!e.enabled) continue;
    const v = (k: string) => {
      const av = e.params[k];
      return av ? valueAt(av, u) : (EFFECTS[e.type].params[k]?.default ?? 0);
    };
    switch (e.type) {
      case "grayscale":
        colorFx.push(grayscaleMatrix(v("amount")));
        break;
      case "sepia":
        colorFx.push(sepiaMatrix(v("amount")));
        break;
      case "sharpen":
        sharpen += v("amount");
        break;
      case "blur":
        blurSq += v("radius") ** 2;
        break;
      case "vignette":
        vignette = { amount: 1 - (1 - vignette.amount) * (1 - v("amount")), size: Math.min(vignette.size, v("size")) };
        break;
      case "glitch":
        glitch = Math.max(glitch, v("amount"));
        break;
      case "zoom":
        zoom *= 1 + v("amount") * (u / c.duration);
        break;
    }
  }

  let source: LayerSource;
  let sw: number;
  let sh: number;
  let fit: number;
  let allMods = mods;
  if (c.kind === "text") {
    const anim = textAnimation(c, u, H);
    allMods = combine(mods, anim.mods);
    source = { kind: "text", style: c.text, visibleChars: anim.chars };
    const size = ctx.textSize(c.text, anim.chars, unit);
    sw = size.width;
    sh = size.height;
    fit = 1;
  } else if (c.kind === "video" || c.kind === "image") {
    const size = ctx.assetSize(c.assetId) ?? { width: W, height: H };
    sw = size.width;
    sh = size.height;
    if (c.kind === "video") {
      const max = c.sourceDuration !== null ? (c.sourceDuration - 1) / TICKS_PER_SECOND : Infinity;
      source = { kind: "video", assetId: c.assetId, time: Math.min(max, Math.max(0, sourceTimeAt(c, u) / TICKS_PER_SECOND)) };
    } else {
      source = { kind: "image", assetId: c.assetId };
    }
    fit = 0; // computed after crop
  } else {
    return null;
  }

  const cw = sw * (1 - c.crop.left - c.crop.right);
  const ch = sh * (1 - c.crop.top - c.crop.bottom);
  if (cw <= 0 || ch <= 0) return null;
  if (fit === 0) fit = Math.min(W / cw, H / ch);
  const scale = param(c, "scale", u) * zoom * allMods.scale;
  const width = cw * fit * scale;
  const height = ch * fit * scale;
  const opacity = Math.min(1, Math.max(0, param(c, "opacity", u))) * allMods.opacity;
  const v = allMods.visible;
  if (width < 0.5 || height < 0.5 || opacity <= 0 || v.x1 <= v.x0 || v.y1 <= v.y0) return null;

  return {
    key,
    clipId: c.id,
    source,
    crop: c.crop,
    flipH: c.flipH,
    flipV: c.flipV,
    cx: W / 2 + param(c, "x", u) * W + allMods.dx,
    cy: H / 2 + param(c, "y", u) * H + allMods.dy,
    width,
    height,
    rotation: param(c, "rotation", u),
    opacity,
    color: colorOps(
      {
        brightness: param(c, "brightness", u),
        contrast: param(c, "contrast", u),
        saturation: param(c, "saturation", u),
        temperature: param(c, "temperature", u),
        tint: param(c, "tint", u),
        exposure: param(c, "exposure", u),
      },
      colorFx,
    ),
    sharpen,
    // Radius is in pixels at 1080p; sigma = radius / 2, scaled to this output.
    blur: (Math.sqrt(blurSq) / 2) * unit,
    vignette: vignette.amount > 0 ? vignette : { amount: 0, size: 1 },
    glitch: glitchAt(glitch, t),
    visible: v,
  };
}

function previousAdjacent(project: Project, c: Clip): Clip | null {
  const list = clipsOnTrack(project, c.trackId);
  const prev = list.find((o) => clipEnd(o) === c.start && o.id !== c.id);
  return prev && prev.kind !== "audio" ? prev : null;
}

export function evaluateFrame(project: Project, t: number, ctx: EvalContext): FramePlan {
  const solo = ctx.solo ?? null;
  const spec = frameAt(project, t, solo);
  const W = ctx.width;
  const H = ctx.height;
  const layers: LayerPlan[] = [];

  for (const l of spec.layers) {
    const c = l.clip;
    const u = t - c.start;
    let mods = NO_MODS;
    const tin = c.transitionIn;
    if (tin && u < tin.duration) {
      const p = u / tin.duration;
      const prev = previousAdjacent(project, c);
      const usable = prev && (solo === null || solo.has(prev.id));
      if (usable) {
        const from = layerFor(prev, prev.duration + u, t, outgoingOf(tin, p, W, H), `${prev.id}#from`, ctx);
        if (from) layers.push(from);
      }
      mods = incoming(tin, p, !!usable, W, H);
    }
    const tout = c.transitionOut;
    if (tout && u >= c.duration - tout.duration) {
      mods = combine(mods, exiting(tout, (c.duration - u) / tout.duration, W, H));
    }
    const layer = layerFor(c, u, t, mods, c.id, ctx);
    if (layer) layers.push(layer);
  }

  const audio: AudioPlan[] = [];
  for (const a of spec.audio) {
    const c = a.clip;
    const u = t - c.start;
    let gain = a.muted || c.audio.muted ? 0 : Math.max(0, param(c, "volume", u));
    if (c.audio.fadeIn > 0 && u < c.audio.fadeIn) gain *= u / c.audio.fadeIn;
    if (c.audio.fadeOut > 0 && u > c.duration - c.audio.fadeOut) gain *= (c.duration - u) / c.audio.fadeOut;
    audio.push({
      key: c.id,
      clipId: c.id,
      assetId: c.assetId,
      time: sourceTimeAt(c, u) / TICKS_PER_SECOND,
      gain,
      rate: speedAt(c, u),
      fromVideo: c.kind === "video",
    });
  }
  return { width: W, height: H, time: t, layers, audio };
}

/** Media clips (video picture/sound) a plan needs elements for, with their source times. */
export function mediaNeeds(project: Project, plan: FramePlan): { clip: MediaClip; time: number; key: string }[] {
  const out: { clip: MediaClip; time: number; key: string }[] = [];
  for (const l of plan.layers) {
    if (l.source.kind !== "video") continue;
    const c = project.clips[l.clipId];
    if (c && isMediaClip(c)) out.push({ clip: c, time: l.source.time, key: l.key });
  }
  return out;
}
