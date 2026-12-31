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
  /**
   * A subtitle track (video tracks only): holds only text clips, which are
   * the subtitle cues, edited in the Subtitles panel and imported/exported as SRT.
   */
  subtitles: boolean;
}

export type EasingCurve = "linear" | "hold" | "easeIn" | "easeOut" | "easeInOut";
export const EASINGS: readonly EasingCurve[] = ["linear", "hold", "easeIn", "easeOut", "easeInOut"];

export interface Keyframe {
  /** Clip-relative ticks. */
  time: number;
  value: number;
  /** Curve of the segment that starts at this keyframe. */
  easing: EasingCurve;
}

/**
 * A numeric parameter that may be animated. Without keyframes it is `value`;
 * with keyframes it is interpolated between them and holds the first/last
 * keyframe's value before/after them.
 */
export interface AnimatedValue {
  value: number;
  keyframes: Keyframe[];
}

/**
 * Built-in clip parameters (all animatable). Missing entries mean the default
 * (see src/effects/registry.ts). Units:
 *  - x, y: offset of the clip's centre from the frame centre, as a fraction of the frame width/height
 *  - scale: 1 = fitted inside the frame ("contain"); rotation: degrees clockwise; opacity: 0..1
 *  - brightness, contrast, saturation, temperature, tint: -1..1 (0 = unchanged); exposure: stops
 *  - volume: linear gain 0..2; speed: playback rate 0.1..4 (media clips)
 */
export type ClipParam =
  | "x"
  | "y"
  | "scale"
  | "rotation"
  | "opacity"
  | "brightness"
  | "contrast"
  | "saturation"
  | "temperature"
  | "tint"
  | "exposure"
  | "volume"
  | "speed";

export type EffectType = "blur" | "sharpen" | "grayscale" | "sepia" | "vignette" | "glitch" | "zoom";
export const EFFECT_TYPES: readonly EffectType[] = ["blur", "sharpen", "grayscale", "sepia", "vignette", "glitch", "zoom"];

export interface Effect {
  id: string;
  type: EffectType;
  enabled: boolean;
  params: Record<string, AnimatedValue>;
}

export type TransitionType = "fade" | "dissolve" | "slide" | "zoom" | "wipe";
export const TRANSITION_TYPES: readonly TransitionType[] = ["fade", "dissolve", "slide", "zoom", "wipe"];
export type Direction = "left" | "right" | "up" | "down";
export const DIRECTIONS: readonly Direction[] = ["left", "right", "up", "down"];

/**
 * Transition at a clip edge. `transitionIn` on a clip that directly follows
 * another on the same track transitions from that clip (which continues into
 * its source handle); otherwise it transitions from transparent.
 */
export interface Transition {
  id: string;
  type: TransitionType;
  /** Ticks. */
  duration: number;
  /** Slide/wipe direction of movement. */
  direction: Direction;
}

/** Fractions of the source cut from each side (non-destructive crop). */
export interface Crop {
  left: number;
  top: number;
  right: number;
  bottom: number;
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
  /** Built-in parameters; a missing key is the default value. */
  params: Partial<Record<ClipParam, AnimatedValue>>;
  crop: Crop;
  flipH: boolean;
  flipV: boolean;
  /** Applied in list order. */
  effects: Effect[];
  transitionIn: Transition | null;
  transitionOut: Transition | null;
}

export interface AudioSettings {
  /** Ticks. */
  fadeIn: number;
  fadeOut: number;
  muted: boolean;
}

/** A clip that plays part of an imported media file. */
export interface MediaClip extends ClipBase {
  kind: "video" | "audio" | "image";
  assetId: number;
  /** Ticks into the source where this clip starts (source "in" point). */
  sourceIn: number;
  /** Length of the source in ticks; null for still images (no limit). */
  sourceDuration: number | null;
  audio: AudioSettings;
  /**
   * Plays the source backwards. `sourceIn` is then the source time shown at
   * the clip's *first* frame, and the source time decreases along the clip.
   */
  reversed: boolean;
}

export type TextAlign = "left" | "center" | "right";
export type TextAnimationType = "none" | "fade" | "slideUp" | "pop" | "typewriter";
export const TEXT_ANIMATIONS: readonly TextAnimationType[] = ["none", "fade", "slideUp", "pop", "typewriter"];

export interface TextAnimation {
  type: TextAnimationType;
  /** Ticks. */
  duration: number;
}

export interface TextStyle {
  content: string;
  fontFamily: string;
  /** Pixels at a 1080 px short side. */
  fontSize: number;
  color: string;
  bold: boolean;
  italic: boolean;
  align: TextAlign;
  /** Box behind the text, or null. "#rrggbbaa" or "#rrggbb". */
  background: string | null;
  outlineColor: string;
  /** Pixels at 1080; 0 = none. */
  outlineWidth: number;
  shadowColor: string;
  /** Pixels at 1080; 0 = none. */
  shadowBlur: number;
  shadowX: number;
  shadowY: number;
  animIn: TextAnimation;
  animOut: TextAnimation;
}

export interface TextClip extends ClipBase {
  kind: "text";
  text: TextStyle;
}

export type Clip = MediaClip | TextClip;

export const PROJECT_SCHEMA_VERSION = 3;

export const MARKER_COLORS = ["#f5a524", "#e5484d", "#30a46c", "#3e8ef7", "#8e4ec6", "#e9e9ec"] as const;
export type MarkerColor = (typeof MARKER_COLORS)[number];

/** A named point on the timeline. */
export interface Marker {
  id: string;
  /** Ticks, on the frame grid. */
  time: number;
  label: string;
  color: MarkerColor;
}

export interface Project {
  schemaVersion: typeof PROJECT_SCHEMA_VERSION;
  name: string;
  settings: ProjectSettings;
  /** Display order, top to bottom. Video tracks are always above audio tracks. */
  tracks: Track[];
  clips: Record<string, Clip>;
  /** Sorted by time. */
  markers: Marker[];
}


export function clipEnd(clip: Clip): number {
  return clip.start + clip.duration;
}

export function isMediaClip(clip: Clip): clip is MediaClip {
  return clip.kind !== "text";
}

/** Which clip kinds a track accepts (subtitle tracks: text only). */
export function trackAccepts(track: TrackKind | Pick<Track, "kind" | "subtitles">, clip: ClipKind): boolean {
  const t = typeof track === "string" ? { kind: track, subtitles: false } : track;
  if (t.subtitles) return clip === "text";
  return t.kind === "audio" ? clip === "audio" : clip !== "audio";
}
