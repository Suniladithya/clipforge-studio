/**
 * A render plan: everything needed to draw one output frame, fully evaluated
 * (keyframes, speed, transitions and text animation already applied). The
 * WebGL preview draws it directly; the final renderer sends it to Rust, which
 * builds the equivalent FFmpeg filter graph. Pixel sizes are output pixels.
 */
import type { TextStyle } from "@/timeline/model";
import type { ColorOps } from "./color";

export interface Rect01 {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export type LayerSource =
  | { kind: "video"; assetId: number; /** Seconds into the source. */ time: number }
  | { kind: "image"; assetId: number }
  | { kind: "text"; style: TextStyle; /** Characters shown (typewriter). */ visibleChars: number };

export interface LayerPlan {
  /** Clip id; a transition's outgoing clip gets the suffix "#from". */
  key: string;
  clipId: string;
  source: LayerSource;
  /** Source crop, fractions of the source. */
  crop: { left: number; top: number; right: number; bottom: number };
  flipH: boolean;
  flipV: boolean;
  /** Centre and size of the layer before rotation. */
  cx: number;
  cy: number;
  width: number;
  height: number;
  /** Degrees clockwise. */
  rotation: number;
  opacity: number;
  color: ColorOps;
  /** 3×3 sharpen strength (0 = off), in layer pixels. */
  sharpen: number;
  /** Gaussian sigma in layer pixels (0 = off). */
  blur: number;
  vignette: { amount: number; size: number };
  /** Strength, horizontal shift per band (fraction of layer width) and colour split (fraction of width). */
  glitch: { amount: number; bands: number[]; split: number } | null;
  /** Visible part of the layer (wipe), fractions of the layer box. */
  visible: Rect01;
}

export interface AudioPlan {
  key: string;
  clipId: string;
  assetId: number;
  /** Seconds into the source. */
  time: number;
  /** Linear gain after volume, fades and mute. */
  gain: number;
  /** Clip playback rate (speed curve at this instant). */
  rate: number;
  /** Video clips play their own sound through their video element. */
  fromVideo: boolean;
}

export interface FramePlan {
  width: number;
  height: number;
  /** Timeline time, ticks. */
  time: number;
  /** Bottom to top. */
  layers: LayerPlan[];
  audio: AudioPlan[];
}

export const FULL: Rect01 = { x0: 0, y0: 0, x1: 1, y1: 1 };

/**
 * The middle of the source frame showing at `time` (seconds). Paused previews
 * seek there and the final renderer renders that frame, so both pick the same
 * frame even when `time` falls on a frame boundary.
 */
export function sourceFrameMiddle(time: number, frameRate: number | null | undefined): number {
  if (!frameRate || !Number.isFinite(frameRate) || frameRate <= 0) return time;
  // The tolerance matches SOURCE_FRAME_EPSILON in the exporter (graph.rs), so a
  // time on a frame boundary picks the same frame in preview and export.
  return (Math.floor((time + 0.002) * frameRate) + 0.5) / frameRate;
}
