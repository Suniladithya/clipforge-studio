/**
 * Timeline data model. Plain, immutable, JSON-serialisable data; no UI.
 * All times are integer ticks (see time.ts). Clip-relative times (keyframes)
 * are measured from the clip's first frame.
 */
export type { MediaAsset, MediaKind } from "@/types/media";

export type AspectRatio = "16:9" | "9:16" | "1:1" | "4:5" | "21:9";
export const ASPECT_RATIOS: readonly AspectRatio[] = ["16:9", "9:16", "1:1", "4:5", "21:9"];

export type FrameRate = 24 | 25 | 30 | 50 | 60;
export const FRAME_RATES: readonly FrameRate[] = [24, 25, 30, 50, 60];

export interface ProjectSettings {
  aspectRatio: AspectRatio;
  frameRate: FrameRate;
}

export type TrackKind = "video" | "audio";

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  /** Row height in pixels (UI preference stored with the project). */
  height: number;
  muted: boolean;
  locked: boolean;
  /** Video tracks: excluded from the composite when hidden. */
  hidden: boolean;
}

export type EasingCurve = "linear" | "hold" | "easeIn" | "easeOut" | "easeInOut";

export interface Keyframe {
  /** Clip-relative ticks. */
  time: number;
  value: number;
  easing: EasingCurve;
}

/** A numeric parameter that may be animated with keyframes. */
export interface AnimatedValue {
  value: number;
  keyframes: Keyframe[];
}

export type EffectType = "opacity" | "volume" | "brightness" | "contrast" | "saturation" | "blur" | "speed";

export interface Effect {
  id: string;
  type: EffectType;
  enabled: boolean;
  params: Record<string, AnimatedValue>;
}

export type TransitionType = "crossfade" | "dipToBlack" | "wipeLeft" | "slideLeft";

export interface Transition {
  id: string;
  type: TransitionType;
  /** Ticks. */
  duration: number;
}

export type ClipKind = "video" | "audio" | "image" | "text";

interface ClipBase {
  id: string;
  trackId: string;
  name: string;
  /** Position on the timeline, ticks. */
  start: number;
  /** Length on the timeline, ticks (at least one frame). */
  duration: number;
  effects: Effect[];
  transitionIn: Transition | null;
  transitionOut: Transition | null;
}

/** A clip that plays part of an imported media file. */
export interface MediaClip extends ClipBase {
  kind: "video" | "audio" | "image";
  assetId: number;
  /** Ticks into the source where this clip starts (source "in" point). */
  sourceIn: number;
  /** Length of the source in ticks; null for still images (no limit). */
  sourceDuration: number | null;
}

export interface TextStyle {
  content: string;
  fontSize: number;
  color: string;
  bold: boolean;
}

export interface TextClip extends ClipBase {
  kind: "text";
  text: TextStyle;
}

export type Clip = MediaClip | TextClip;

export const PROJECT_SCHEMA_VERSION = 1;

export interface Project {
  schemaVersion: typeof PROJECT_SCHEMA_VERSION;
  name: string;
  settings: ProjectSettings;
  /** Display order, top to bottom. Video tracks are always above audio tracks. */
  tracks: Track[];
  clips: Record<string, Clip>;
}

/** Source "out" point (exclusive), ticks. */
export function sourceOut(clip: MediaClip): number {
  return clip.sourceIn + clip.duration;
}

export function clipEnd(clip: Clip): number {
  return clip.start + clip.duration;
}

export function isMediaClip(clip: Clip): clip is MediaClip {
  return clip.kind !== "text";
}

/** Which clip kinds a track kind accepts. */
export function trackAccepts(track: TrackKind, clip: ClipKind): boolean {
  return track === "audio" ? clip === "audio" : clip !== "audio";
}
