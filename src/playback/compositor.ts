/**
 * What the preview shows and plays at a timeline time. Pure functions over
 * the project document (no DOM), so the rules are unit-tested.
 *
 * Rules:
 * - Visual layers come from video tracks that are not hidden. Lower tracks in
 *   the list are drawn first; the top track ends up on top.
 * - A clip is active on [start, start + duration).
 * - Video clips play their own sound (unless their track is muted). Audio
 *   clips on audio tracks play sound only.
 * - With a solo set ("preview selected clips"), only those clips are used.
 */
import { clipEnd, isMediaClip, type Clip, type MediaClip, type Project, type TextClip, type Track } from "@/timeline/model";
import { projectDuration } from "@/timeline/operations";
import { sourceTimeAt } from "@/timeline/speed";
import { TICKS_PER_SECOND } from "@/timeline/time";

export type VisualLayer =
  | { kind: "video"; clip: MediaClip; track: Track; mediaTime: number }
  | { kind: "image"; clip: MediaClip; track: Track }
  | { kind: "text"; clip: TextClip; track: Track };

export interface AudioSource {
  clip: MediaClip;
  track: Track;
  /** Seconds into the source media. */
  mediaTime: number;
  muted: boolean;
}

export interface FrameSpec {
  /** Bottom to top. */
  layers: VisualLayer[];
  audio: AudioSource[];
}

export type Solo = ReadonlySet<string> | null;

const isActive = (c: Clip, t: number) => c.start <= t && t < clipEnd(c);
const included = (c: Clip, solo: Solo) => solo === null || solo.has(c.id);

/** Seconds into the source media for timeline time `t` (ticks), following the clip's speed curve. */
export function mediaTimeAt(clip: MediaClip, t: number): number {
  return sourceTimeAt(clip, t - clip.start) / TICKS_PER_SECOND;
}

function clipsByTrack(project: Project): Map<string, Clip[]> {
  const map = new Map<string, Clip[]>();
  for (const c of Object.values(project.clips)) {
    const list = map.get(c.trackId);
    if (list) list.push(c);
    else map.set(c.trackId, [c]);
  }
  return map;
}

export function frameAt(project: Project, t: number, solo: Solo = null): FrameSpec {
  const byTrack = clipsByTrack(project);
  const layers: VisualLayer[] = [];
  const audio: AudioSource[] = [];

  // Bottom-most track first.
  for (let i = project.tracks.length - 1; i >= 0; i--) {
    const track = project.tracks[i] as Track;
    for (const clip of byTrack.get(track.id) ?? []) {
      if (!isActive(clip, t) || !included(clip, solo)) continue;
      if (track.kind === "video") {
        if (!track.hidden) {
          if (clip.kind === "text") layers.push({ kind: "text", clip, track });
          else if (clip.kind === "image") layers.push({ kind: "image", clip, track });
          else if (clip.kind === "video") layers.push({ kind: "video", clip, track, mediaTime: mediaTimeAt(clip, t) });
        }
        if (clip.kind === "video") audio.push({ clip, track, mediaTime: mediaTimeAt(clip, t), muted: track.muted });
      } else if (isMediaClip(clip)) {
        audio.push({ clip, track, mediaTime: mediaTimeAt(clip, t), muted: track.muted });
      }
    }
  }
  return { layers, audio };
}

/**
 * Media clips that start within (t, t + lookahead]: their elements are
 * prepared (loaded and seeked) before they are needed.
 */
export function upcomingMediaClips(project: Project, t: number, lookahead: number, solo: Solo = null): MediaClip[] {
  // Hidden tracks are included: their clips still play sound.
  return Object.values(project.clips)
    .filter((c): c is MediaClip => isMediaClip(c) && c.kind !== "image")
    .filter((c) => c.start > t && c.start <= t + lookahead && included(c, solo))
    .sort((a, b) => a.start - b.start);
}

/** The time span playback covers: the whole sequence, or the solo clips' span. */
export function playbackRange(project: Project, solo: Solo = null): { start: number; end: number } {
  if (solo === null) return { start: 0, end: projectDuration(project) };
  const clips = Object.values(project.clips).filter((c) => solo.has(c.id));
  if (clips.length === 0) return { start: 0, end: 0 };
  return { start: Math.min(...clips.map((c) => c.start)), end: Math.max(...clips.map(clipEnd)) };
}

/**
 * Fits a source of size sw x sh inside dw x dh keeping aspect ratio
 * ("contain"), centred. Returns the destination rectangle.
 */
export function containRect(sw: number, sh: number, dw: number, dh: number): { x: number; y: number; w: number; h: number } {
  if (sw <= 0 || sh <= 0) return { x: 0, y: 0, w: dw, h: dh };
  const scale = Math.min(dw / sw, dh / sh);
  const w = sw * scale;
  const h = sh * scale;
  return { x: (dw - w) / 2, y: (dh - h) / 2, w, h };
}
