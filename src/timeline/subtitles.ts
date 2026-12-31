/**
 * Subtitle tracks. A subtitle track is a video track flagged `subtitles`; its
 * clips are ordinary text clips (the cues), so they render, export and edit
 * like any text. These operations add the cue-level editing on top.
 */
import { type Cue } from "./srt";
import { type Clip, type Project, type TextClip, type TextStyle, clipEnd } from "./model";
import {
  DEFAULT_TEXT_STYLE,
  type IdFactory,
  clipDefaults,
  clipsOnTrack,
  getTrack,
  makeTrack,
  newId,
  updateText,
} from "./operations";
import { TICKS_PER_SECOND, secondsToTicks, snapToFrame, ticksPerFrame } from "./time";

/** Readable subtitle look: white on a translucent box, near the bottom. */
export const SUBTITLE_STYLE: TextStyle = {
  ...DEFAULT_TEXT_STYLE,
  content: "",
  fontSize: 46,
  bold: false,
  background: "#000000a6",
  outlineWidth: 0,
  animIn: { type: "none", duration: 0 },
  animOut: { type: "none", duration: 0 },
};
/** Vertical offset of subtitles from the frame centre (fraction of height). */
export const SUBTITLE_Y = 0.38;
const SUBTITLE_TRACK_HEIGHT = 44;

export function isSubtitleTrack(p: Project, trackId: string): boolean {
  return getTrack(p, trackId)?.subtitles === true;
}

export function subtitleTracks(p: Project) {
  return p.tracks.filter((t) => t.subtitles);
}

/** Adds a subtitle track on top of the video tracks. */
export function addSubtitleTrack(p: Project, ids: IdFactory = newId): { project: Project; trackId: string } {
  const n = subtitleTracks(p).length + 1;
  const track = {
    ...makeTrack("video", n === 1 ? "Subtitles" : `Subtitles ${n}`, ids()),
    subtitles: true,
    height: SUBTITLE_TRACK_HEIGHT,
  };
  return { project: { ...p, tracks: [track, ...p.tracks] }, trackId: track.id };
}

/** Cues of a track in time order. */
export function cuesOf(p: Project, trackId: string): TextClip[] {
  return clipsOnTrack(p, trackId).filter((c): c is TextClip => c.kind === "text");
}

function styleOf(p: Project, trackId: string): { text: TextStyle; y: number } {
  const first = cuesOf(p, trackId)[0];
  return first ? { text: first.text, y: first.params.y?.value ?? SUBTITLE_Y } : { text: SUBTITLE_STYLE, y: SUBTITLE_Y };
}

function cueClip(p: Project, trackId: string, start: number, end: number, content: string, id: string): TextClip {
  const { text, y } = styleOf(p, trackId);
  const name = content.replace(/\s+/g, " ").slice(0, 60) || "Subtitle";
  return {
    id,
    kind: "text",
    trackId,
    name,
    start,
    duration: end - start,
    text: { ...text, content },
    ...clipDefaults(),
    params: { y: { value: y, keyframes: [] } },
  };
}

/** The free stretch of a subtitle track around time t (between neighbouring cues). */
function gapAround(p: Project, trackId: string, t: number): [number, number] | null {
  const cues = cuesOf(p, trackId);
  if (cues.some((c) => c.start <= t && t < clipEnd(c))) return null;
  const before = Math.max(0, ...cues.filter((c) => clipEnd(c) <= t).map(clipEnd));
  const after = Math.min(Infinity, ...cues.filter((c) => c.start > t).map((c) => c.start));
  return [before, after];
}

/** Adds a cue at `t` (2 s, shortened to fit before the next cue). Null if `t` is inside a cue. */
export function addCue(
  p: Project,
  trackId: string,
  t: number,
  content = "New subtitle",
  ids: IdFactory = newId,
): { project: Project; clipId: string } | null {
  const track = getTrack(p, trackId);
  if (!track?.subtitles || track.locked) return null;
  const fps = p.settings.frameRate;
  const start = Math.max(0, snapToFrame(t, fps));
  const gap = gapAround(p, trackId, start);
  if (!gap) return null;
  const end = Math.min(gap[1], start + secondsToTicks(2));
  if (end - start < ticksPerFrame(fps)) return null;
  const clip = cueClip(p, trackId, start, end, content, ids());
  return { project: { ...p, clips: { ...p.clips, [clip.id]: clip } }, clipId: clip.id };
}

/**
 * Changes a cue's timing (snapped to frames, kept between its neighbours,
 * at least one frame long) and/or text.
 */
export function updateCue(p: Project, clipId: string, patch: { start?: number; end?: number; text?: string }): Project {
  const c = p.clips[clipId];
  if (!c || c.kind !== "text" || !isSubtitleTrack(p, c.trackId) || getTrack(p, c.trackId)?.locked) return p;
  const fps = p.settings.frameRate;
  const tpf = ticksPerFrame(fps);
  const others = cuesOf(p, c.trackId).filter((o) => o.id !== c.id);
  const prevEnd = Math.max(0, ...others.filter((o) => clipEnd(o) <= c.start).map(clipEnd));
  const nextStart = Math.min(Infinity, ...others.filter((o) => o.start >= clipEnd(c)).map((o) => o.start));
  let start = patch.start === undefined ? c.start : snapToFrame(patch.start, fps);
  let end = patch.end === undefined ? clipEnd(c) : snapToFrame(patch.end, fps);
  start = Math.min(Math.max(start, prevEnd), nextStart - tpf);
  end = Math.min(Math.max(end, start + tpf), nextStart);
  let next: Clip = c;
  if (start !== c.start || end !== clipEnd(c)) next = { ...c, start, duration: end - start };
  const clips = next === c ? p.clips : { ...p.clips, [c.id]: next };
  const moved = next === c ? p : { ...p, clips };
  if (patch.text === undefined || patch.text === c.text.content) return moved;
  const withText = updateText(moved, c.id, { content: patch.text });
  const cue = withText.clips[c.id] as TextClip;
  const name = patch.text.replace(/\s+/g, " ").slice(0, 60) || "Subtitle";
  return { ...withText, clips: { ...withText.clips, [c.id]: { ...cue, name } } };
}

/** Applies a style change to every cue on the track (one undo step). */
export function setSubtitleStyle(p: Project, trackId: string, patch: Partial<TextStyle>, y?: number): Project {
  let next = p;
  for (const c of cuesOf(p, trackId)) {
    next = updateText(next, c.id, patch);
    if (y !== undefined) {
      const cue = next.clips[c.id] as TextClip;
      next = {
        ...next,
        clips: { ...next.clips, [c.id]: { ...cue, params: { ...cue.params, y: { value: y, keyframes: [] } } } },
      };
    }
  }
  return next;
}

/**
 * Puts SRT cues on a subtitle track. "replace" removes the track's cues
 * first. Times are snapped to frames; a cue that would overlap the previous
 * one starts after it, and cues left shorter than a frame are dropped.
 * Returns how many cues were placed.
 */
export function importCues(
  p: Project,
  trackId: string,
  cues: readonly Cue[],
  mode: "replace" | "append",
  ids: IdFactory = newId,
): { project: Project; added: number } {
  const track = getTrack(p, trackId);
  if (!track?.subtitles || track.locked) return { project: p, added: 0 };
  const fps = p.settings.frameRate;
  const tpf = ticksPerFrame(fps);
  const clips: Record<string, Clip> = {};
  for (const [id, c] of Object.entries(p.clips)) if (mode === "append" || c.trackId !== trackId) clips[id] = c;
  const base = { ...p, clips };
  const existing = mode === "append" ? cuesOf(p, trackId).map((c): [number, number] => [c.start, clipEnd(c)]) : [];
  const taken = (a: number, b: number) => existing.some(([s, e]) => a < e && s < b);
  let added = 0;
  let prevEnd = 0;
  for (const cue of [...cues].sort((a, b) => a.start - b.start)) {
    const start = Math.max(prevEnd, snapToFrame(secondsToTicks(cue.start), fps));
    let end = snapToFrame(secondsToTicks(cue.end), fps);
    if (end - start < tpf) end = start + tpf;
    // Appending: skip cues that collide with ones already on the track.
    if (taken(start, end)) continue;
    const clip = cueClip(base, trackId, start, end, cue.text, ids());
    clips[clip.id] = clip;
    prevEnd = end;
    added++;
  }
  return { project: added === 0 && mode === "append" ? p : { ...base, clips }, added };
}

/** The track's cues as SRT cues (seconds). */
export function exportCues(p: Project, trackId: string): Cue[] {
  return cuesOf(p, trackId).map((c) => ({
    start: c.start / TICKS_PER_SECOND,
    end: clipEnd(c) / TICKS_PER_SECOND,
    text: c.text.content,
  }));
}
