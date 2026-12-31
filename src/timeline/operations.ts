/**
 * Pure timeline operations. Every function takes a Project and returns a new
 * Project (structurally shared), or returns the *same* Project object when the
 * edit is not allowed or changes nothing (locked track, zero move, ...).
 *
 * Invariants maintained by every operation (see validateProject):
 *  - all times are non-negative integer ticks aligned to the project frame grid
 *  - clips are at least one frame long
 *  - clips on the same track never overlap (overlapping edits overwrite, as in an NLE)
 *  - media clips stay inside their source: 0 <= sourceIn, sourceIn + ∫speed <= sourceDuration
 *  - keyframes lie inside their clip; transitions and audio fades fit inside the clip
 *  - clips only live on tracks that accept their kind
 */
import {
  type AspectRatio,
  type Clip,
  type AnimatedValue,
  type AudioSettings,
  type ClipParam,
  type EasingCurve,
  type Effect,
  type Transition,
  type Crop,
  type FrameRate,
  type MediaAsset,
  type MediaClip,
  type Project,
  type ProjectSettings,
  type TextClip,
  type TextStyle,
  type Track,
  type TrackKind,
  type Marker,
  type MarkerColor,
  MARKER_COLORS,
  PROJECT_SCHEMA_VERSION,
  clipEnd,
  isMediaClip,
  trackAccepts,
} from "./model";
import { keyframeIndexAt, scaleAnimated, setValueAt, shiftAnimated, valueAt, withKeyframe, withoutKeyframe } from "./animation";
import { CLIP_PARAMS, clampParam } from "./params";
import { SPEED_LIMITS, direction, maxDurationInSource, sourceBehind, sourceOffset, sourceOut, sourceSpan } from "./speed";
import { floorToFrame, secondsToTicks, snapToFrame, ticksPerFrame } from "./time";

export type IdFactory = () => string;
export const newId: IdFactory = () => crypto.randomUUID();

export const DEFAULT_TRACK_HEIGHT: Record<TrackKind, number> = { video: 64, audio: 48 };
export const TRACK_HEIGHT_LIMITS = { min: 32, max: 160 } as const;
export const DEFAULT_STILL_SECONDS = 5;
export const DEFAULT_TEXT_STYLE: TextStyle = {
  content: "Title",
  fontFamily: "Segoe UI",
  fontSize: 64,
  color: "#ffffff",
  bold: true,
  italic: false,
  align: "center",
  background: null,
  outlineColor: "#000000",
  outlineWidth: 0,
  shadowColor: "#000000b3",
  shadowBlur: 0,
  shadowX: 0,
  shadowY: 0,
  animIn: { type: "none", duration: 300 },
  animOut: { type: "none", duration: 300 },
};
export const NO_CROP: Crop = { left: 0, top: 0, right: 0, bottom: 0 };
export const TEXT_SIZE_LIMITS = { min: 8, max: 400 } as const;

/** Fields every new clip starts with (nothing applied). */
export function clipDefaults() {
  return {
    params: {},
    crop: NO_CROP,
    flipH: false,
    flipV: false,
    effects: [],
    transitionIn: null,
    transitionOut: null,
  };
}

// ---------------------------------------------------------------------------
// Construction

export function makeTrack(kind: TrackKind, name: string, id: string): Track {
  return { id, kind, name, height: DEFAULT_TRACK_HEIGHT[kind], muted: false, locked: false, hidden: false, subtitles: false };
}

export function createProject(
  name: string,
  settings: ProjectSettings = { aspectRatio: "16:9", frameRate: 30 },
  ids: IdFactory = newId,
): Project {
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    name,
    settings,
    tracks: [makeTrack("video", "Video 1", ids()), makeTrack("audio", "Audio 1", ids())],
    clips: {},
    markers: [],
  };
}

/**
 * Builds a clip for an imported asset. `targetKind` is the kind of track it
 * goes on: a video asset dropped on an audio track becomes an audio clip
 * using the video file's sound. Returns null if the asset can't go there.
 */
export function createMediaClip(
  asset: MediaAsset,
  trackKind: TrackKind,
  trackId: string,
  start: number,
  fps: FrameRate,
  ids: IdFactory = newId,
): MediaClip | null {
  if (asset.status !== "ready") return null;
  let kind: MediaClip["kind"];
  if (trackKind === "audio") {
    if (asset.kind === "image" || (asset.kind === "video" && !asset.audioCodec)) return null;
    kind = "audio";
  } else {
    if (asset.kind === "audio") return null;
    kind = asset.kind;
  }
  const sourceDuration =
    asset.kind === "image" || asset.durationSeconds === null ? null : secondsToTicks(asset.durationSeconds);
  const tpf = ticksPerFrame(fps);
  const duration =
    sourceDuration === null
      ? secondsToTicks(DEFAULT_STILL_SECONDS)
      : Math.max(tpf, floorToFrame(sourceDuration, fps));
  if (sourceDuration !== null && sourceDuration < tpf) return null; // shorter than one frame
  return {
    id: ids(),
    kind,
    trackId,
    name: asset.fileName,
    start: Math.max(0, snapToFrame(start, fps)),
    duration,
    assetId: asset.id,
    sourceIn: 0,
    sourceDuration,
    audio: { fadeIn: 0, fadeOut: 0, muted: false },
    reversed: false,
    ...clipDefaults(),
  };
}

export function createTextClip(
  trackId: string,
  start: number,
  fps: FrameRate,
  ids: IdFactory = newId,
  style: Partial<TextStyle> = {},
): TextClip {
  const text = { ...DEFAULT_TEXT_STYLE, ...style };
  return {
    id: ids(),
    kind: "text",
    trackId,
    name: text.content,
    start: Math.max(0, snapToFrame(start, fps)),
    duration: secondsToTicks(DEFAULT_STILL_SECONDS),
    text,
    ...clipDefaults(),
  };
}

// ---------------------------------------------------------------------------
// Queries

export function getTrack(p: Project, id: string): Track | undefined {
  return p.tracks.find((t) => t.id === id);
}

export function trackIndex(p: Project, id: string): number {
  return p.tracks.findIndex((t) => t.id === id);
}

/** Clips on a track, sorted by start. */
export function clipsOnTrack(p: Project, trackId: string): Clip[] {
  return Object.values(p.clips)
    .filter((c) => c.trackId === trackId)
    .sort((a, b) => a.start - b.start);
}

/** End of the last clip, ticks. */
export function projectDuration(p: Project): number {
  let end = 0;
  for (const c of Object.values(p.clips)) end = Math.max(end, clipEnd(c));
  return end;
}

function minDuration(p: Project): number {
  return ticksPerFrame(p.settings.frameRate);
}

function isEditable(p: Project, clip: Clip | undefined): clip is Clip {
  if (!clip) return false;
  const track = getTrack(p, clip.trackId);
  return !!track && !track.locked;
}

/** Ids of existing clips on unlocked tracks. */
export function editableIds(p: Project, ids: Iterable<string>): string[] {
  return [...new Set(ids)].filter((id) => isEditable(p, p.clips[id]));
}

/** Clips under a time point (start <= t < end). */
export function clipsAt(p: Project, t: number): Clip[] {
  return Object.values(p.clips).filter((c) => c.start <= t && t < clipEnd(c));
}

// ---------------------------------------------------------------------------
// Internal helpers

function withClips(p: Project, clips: Record<string, Clip>): Project {
  return { ...p, clips };
}

function mapParams(
  params: Partial<Record<ClipParam, AnimatedValue>>,
  fn: (av: AnimatedValue) => AnimatedValue,
): Partial<Record<ClipParam, AnimatedValue>> {
  let changed = false;
  const out: Partial<Record<ClipParam, AnimatedValue>> = {};
  for (const [k, v] of Object.entries(params) as [ClipParam, AnimatedValue][]) {
    const n = fn(v);
    if (n !== v) changed = true;
    out[k] = n;
  }
  return changed ? out : params;
}

function mapEffects(effects: Effect[], fn: (av: AnimatedValue) => AnimatedValue): Effect[] {
  let changed = false;
  const out = effects.map((e) => {
    const params: Record<string, AnimatedValue> = {};
    let local = false;
    for (const [k, v] of Object.entries(e.params)) {
      const n = fn(v);
      if (n !== v) local = true;
      params[k] = n;
    }
    if (!local) return e;
    changed = true;
    return { ...e, params };
  });
  return changed ? out : effects;
}

/** Applies `fn` to every animated value of a clip (built-in params and effects). */
function mapAnimation<C extends Clip>(c: C, fn: (av: AnimatedValue) => AnimatedValue): C {
  const params = mapParams(c.params, fn);
  const effects = mapEffects(c.effects, fn);
  return params === c.params && effects === c.effects ? c : { ...c, params, effects };
}

/** Transitions, audio fades and text animations must fit inside the clip. */
function fitEdges<C extends Clip>(c: C): C {
  let next: Clip = c;
  const d = c.duration;
  const tin = c.transitionIn;
  const tout = c.transitionOut;
  if (tin && tin.duration > d) next = { ...next, transitionIn: { ...tin, duration: d } };
  if (tout && tout.duration + (next.transitionIn?.duration ?? 0) > d) {
    const room = d - (next.transitionIn?.duration ?? 0);
    next = { ...next, transitionOut: room > 0 ? { ...tout, duration: room } : null };
  }
  if (isMediaClip(next) && (next.audio.fadeIn + next.audio.fadeOut > d)) {
    const fadeIn = Math.min(next.audio.fadeIn, d);
    next = { ...next, audio: { ...next.audio, fadeIn, fadeOut: Math.min(next.audio.fadeOut, d - fadeIn) } };
  }
  return next as C;
}

/**
 * The part [from, to) of a clip, as its own clip: the source in point follows
 * the speed curve, keyframes are shifted (with boundary keys so the visible
 * animation is unchanged), and transitions/fades only stay on edges that survive.
 */
export function sliceClip(c: Clip, from: number, to: number, id: string): Clip {
  const keepIn = from === c.start;
  const keepOut = to === clipEnd(c);
  let next = reframe(c, from, to);
  next = { ...next, id, transitionIn: keepIn ? next.transitionIn : null, transitionOut: keepOut ? next.transitionOut : null };
  if (isMediaClip(next)) {
    next = { ...next, audio: { ...next.audio, fadeIn: keepIn ? next.audio.fadeIn : 0, fadeOut: keepOut ? next.audio.fadeOut : 0 } };
  }
  return fitEdges(next);
}

/** Re-bases a clip onto [from, to) of its own timeline (narrower or wider). */
function reframe(c: Clip, from: number, to: number): Clip {
  const offset = from - c.start;
  const duration = to - from;
  const animated = mapAnimation(c, (av) => shiftAnimated(av, offset, duration));
  const base = { ...animated, start: from, duration };
  if (!isMediaClip(c)) return base as TextClip;
  const sourceIn =
    c.sourceDuration === null
      ? 0
      : Math.min(c.sourceDuration, Math.max(0, c.sourceIn + direction(c) * Math.round(sourceOffset(c, offset))));
  return { ...(base as MediaClip), sourceIn };
}

/**
 * Frees [start, end) on a track by trimming, splitting or removing the clips
 * there: an "overwrite" edit. Clips in `keep` are left alone.
 */
export function clearRange(
  p: Project,
  trackId: string,
  start: number,
  end: number,
  keep: ReadonlySet<string>,
  ids: IdFactory = newId,
): Project {
  const onTrack = Object.values(p.clips).filter((c) => c.trackId === trackId);
  const clips = { ...p.clips };
  return clearRangeInPlace(clips, onTrack, start, end, keep, ids) ? withClips(p, clips) : p;
}

/**
 * clearRange on a working copy: mutates `clips` and updates `onTrack` (that
 * track's clips) to match. Returns whether anything changed. Lets multi-clip
 * edits copy the clip map once instead of once per clip.
 */
function clearRangeInPlace(
  clips: Record<string, Clip>,
  onTrack: Clip[],
  start: number,
  end: number,
  keep: ReadonlySet<string>,
  ids: IdFactory,
): boolean {
  let changed = false;
  const next: Clip[] = [];
  for (const c of onTrack) {
    const cEnd = clipEnd(c);
    if (keep.has(c.id) || c.start >= end || cEnd <= start) {
      next.push(c);
      continue;
    }
    changed = true;
    delete clips[c.id];
    if (c.start < start) {
      const head = sliceClip(c, c.start, start, c.id); // keep the head
      clips[head.id] = head;
      next.push(head);
    }
    if (cEnd > end) {
      // keep the tail (as the same clip if the head was dropped)
      const tailId = c.start < start ? ids() : c.id;
      const tail = sliceClip(c, end, cEnd, tailId);
      clips[tailId] = tail;
      next.push(tail);
    }
  }
  if (changed) onTrack.splice(0, onTrack.length, ...next);
  return changed;
}

// ---------------------------------------------------------------------------
// Clip edits

/** Places a clip, overwriting whatever is under it on its track. */
export function addClip(p: Project, clip: Clip, ids: IdFactory = newId): Project {
  const track = getTrack(p, clip.trackId);
  if (!track || track.locked || !trackAccepts(track, clip.kind) || p.clips[clip.id]) return p;
  const fps = p.settings.frameRate;
  const placed = { ...clip, start: Math.max(0, snapToFrame(clip.start, fps)) };
  const cleared = clearRange(p, track.id, placed.start, clipEnd(placed), new Set(), ids);
  return withClips(cleared, { ...cleared.clips, [placed.id]: placed });
}

/**
 * Moves clips by `delta` ticks and `trackOffset` rows. Relative positions are
 * preserved. If any clip can't go `trackOffset` rows (missing, locked or
 * wrong-kind track), the move stays on the original tracks.
 */
export function moveClips(
  p: Project,
  clipIds: Iterable<string>,
  delta: number,
  trackOffset: number,
  ids: IdFactory = newId,
): Project {
  const moving = editableIds(p, clipIds).map((id) => p.clips[id] as Clip);
  if (moving.length === 0) return p;
  const fps = p.settings.frameRate;

  let d = snapToFrame(delta, fps);
  const earliest = Math.min(...moving.map((c) => c.start));
  if (earliest + d < 0) d = -earliest;

  const targetFor = (c: Clip, offset: number): Track | undefined => {
    const t = p.tracks[trackIndex(p, c.trackId) + offset];
    return t && !t.locked && trackAccepts(t, c.kind) ? t : undefined;
  };
  const offset = moving.every((c) => targetFor(c, trackOffset)) ? trackOffset : 0;
  if (d === 0 && offset === 0) return p;

  // One working copy of the clip map, indexed by track: O(clips) per move,
  // not O(clips x moved clips). Matters while dragging large selections.
  const movedIds = new Set(moving.map((c) => c.id));
  const clips = { ...p.clips };
  for (const id of movedIds) delete clips[id];
  const byTrack = new Map<string, Clip[]>();
  for (const c of Object.values(clips)) {
    const list = byTrack.get(c.trackId);
    if (list) list.push(c);
    else byTrack.set(c.trackId, [c]);
  }
  for (const c of moving) {
    const target = targetFor(c, offset) as Track;
    const moved: Clip = { ...c, trackId: target.id, start: c.start + d };
    let list = byTrack.get(target.id);
    if (!list) byTrack.set(target.id, (list = []));
    clearRangeInPlace(clips, list, moved.start, clipEnd(moved), movedIds, ids);
    clips[moved.id] = moved;
    list.push(moved);
  }
  return withClips(p, clips);
}

/**
 * Moves one edge of a clip. Trims stop at neighbouring clips (they never
 * overwrite) and, for video/audio, at the ends of the source media.
 */
export function trimClip(p: Project, clipId: string, edge: "start" | "end", to: number): Project {
  const c = p.clips[clipId];
  if (!isEditable(p, c)) return p;
  const fps = p.settings.frameRate;
  const minDur = minDuration(p);
  const target = snapToFrame(to, fps);
  const end = clipEnd(c);
  const others = clipsOnTrack(p, c.trackId).filter((o) => o.id !== c.id);
  const media = isMediaClip(c) ? c : null;

  if (edge === "start") {
    const prevEnd = Math.max(0, ...others.filter((o) => clipEnd(o) <= c.start).map(clipEnd));
    // Extending left plays the source before sourceIn (after it, if reversed) at the starting speed.
    const sourceLimit =
      media && media.sourceDuration !== null && media.kind !== "image"
        ? c.start - floorToFrame(sourceBehind(media) / sourceOffset(media, 1), fps)
        : 0;
    const lower = Math.max(prevEnd, sourceLimit, 0);
    const upper = end - minDur;
    const newStart = Math.min(Math.max(target, lower), upper);
    if (newStart === c.start) return p;
    return withClips(p, { ...p.clips, [c.id]: sliceClipEdges(c, newStart, end) });
  }

  const nextStart = Math.min(Infinity, ...others.filter((o) => o.start >= end).map((o) => o.start));
  const sourceLimit = media ? c.start + floorToFrame(Math.floor(maxDurationInSource(media) + 1e-6), fps) : Infinity;
  const upper = Math.min(nextStart, sourceLimit);
  const lower = c.start + minDur;
  const newEnd = Math.max(Math.min(target, upper), lower);
  if (newEnd === end) return p;
  return withClips(p, { ...p.clips, [c.id]: sliceClipEdges(c, c.start, newEnd) });
}

/** Like sliceClip but also allows *extending* past the current edges (trim outwards). */
function sliceClipEdges(c: Clip, from: number, to: number): Clip {
  return fitEdges(reframe(c, from, to));
}

/**
 * Splits clips at `at`. With `clipIds` = null, splits every clip under `at` on
 * unlocked tracks. The left part keeps the original id. Returns the new
 * right-hand clip ids.
 */
export function splitClips(
  p: Project,
  clipIds: Iterable<string> | null,
  at: number,
  ids: IdFactory = newId,
): { project: Project; created: string[] } {
  const t = snapToFrame(at, p.settings.frameRate);
  const candidates = clipIds === null ? clipsAt(p, t).map((c) => c.id) : [...clipIds];
  const targets = editableIds(p, candidates)
    .map((id) => p.clips[id] as Clip)
    .filter((c) => c.start < t && t < clipEnd(c));
  if (targets.length === 0) return { project: p, created: [] };

  const clips = { ...p.clips };
  const created: string[] = [];
  for (const c of targets) {
    const rightId = ids();
    clips[c.id] = sliceClip(c, c.start, t, c.id);
    clips[rightId] = sliceClip(c, t, clipEnd(c), rightId);
    created.push(rightId);
  }
  return { project: withClips(p, clips), created };
}

export function deleteClips(p: Project, clipIds: Iterable<string>): Project {
  const ids = editableIds(p, clipIds);
  if (ids.length === 0) return p;
  const clips = { ...p.clips };
  for (const id of ids) delete clips[id];
  return withClips(p, clips);
}

/** First start >= from where `duration` ticks are free on a track. */
export function findFreeSlot(p: Project, trackId: string, from: number, duration: number): number {
  let t = from;
  for (const c of clipsOnTrack(p, trackId)) {
    if (clipEnd(c) <= t) continue;
    if (c.start >= t + duration) break;
    t = clipEnd(c);
  }
  return t;
}

/**
 * Copies clips to just after the selection's end, on the same tracks, using
 * the first free space so nothing is overwritten. Returns the copies' ids.
 */
export function duplicateClips(
  p: Project,
  clipIds: Iterable<string>,
  ids: IdFactory = newId,
): { project: Project; created: string[] } {
  const sources = editableIds(p, clipIds)
    .map((id) => p.clips[id] as Clip)
    .sort((a, b) => a.start - b.start);
  if (sources.length === 0) return { project: p, created: [] };
  const offset = Math.max(...sources.map(clipEnd)) - Math.min(...sources.map((c) => c.start));
  let next = p;
  const created: string[] = [];
  for (const c of sources) {
    const id = ids();
    const start = findFreeSlot(next, c.trackId, c.start + offset, c.duration);
    next = withClips(next, { ...next.clips, [id]: { ...c, id, start } });
    created.push(id);
  }
  return { project: next, created };
}

export function updateText(p: Project, clipId: string, patch: Partial<TextStyle>): Project {
  const c = p.clips[clipId];
  if (!isEditable(p, c) || c.kind !== "text") return p;
  const text = { ...c.text, ...patch };
  if (patch.fontSize !== undefined) {
    text.fontSize = Math.min(TEXT_SIZE_LIMITS.max, Math.max(TEXT_SIZE_LIMITS.min, Math.round(patch.fontSize)));
  }
  text.outlineWidth = Math.min(40, Math.max(0, text.outlineWidth));
  text.shadowBlur = Math.min(100, Math.max(0, text.shadowBlur));
  text.shadowX = Math.min(200, Math.max(-200, text.shadowX));
  text.shadowY = Math.min(200, Math.max(-200, text.shadowY));
  const half = Math.floor(c.duration / 2);
  text.animIn = { ...text.animIn, duration: Math.min(half, Math.max(0, Math.round(text.animIn.duration))) };
  text.animOut = { ...text.animOut, duration: Math.min(half, Math.max(0, Math.round(text.animOut.duration))) };
  const name = text.content.trim() || "Text";
  return withClips(p, { ...p.clips, [c.id]: { ...c, text, name } });
}

export function renameClip(p: Project, clipId: string, name: string): Project {
  const c = p.clips[clipId];
  const trimmed = name.trim();
  if (!isEditable(p, c) || !trimmed || trimmed === c.name) return p;
  return withClips(p, { ...p.clips, [c.id]: { ...c, name: trimmed } });
}

// ---------------------------------------------------------------------------
// Tracks

export function addTrack(p: Project, kind: TrackKind, ids: IdFactory = newId): { project: Project; trackId: string } {
  const n = p.tracks.filter((t) => t.kind === kind).length + 1;
  const track = makeTrack(kind, `${kind === "video" ? "Video" : "Audio"} ${n}`, ids());
  // New video tracks go on top (they composite above); audio tracks at the bottom.
  const tracks = kind === "video" ? [track, ...p.tracks] : [...p.tracks, track];
  return { project: { ...p, tracks }, trackId: track.id };
}

/** Removes a track and every clip on it. Locked tracks can't be removed. */
export function removeTrack(p: Project, trackId: string): Project {
  const track = getTrack(p, trackId);
  if (!track || track.locked) return p;
  const clips = Object.fromEntries(Object.entries(p.clips).filter(([, c]) => c.trackId !== trackId));
  return { ...p, tracks: p.tracks.filter((t) => t.id !== trackId), clips };
}

export type TrackPatch = Partial<Pick<Track, "name" | "muted" | "locked" | "hidden" | "height">>;

export function updateTrack(p: Project, trackId: string, patch: TrackPatch): Project {
  const i = trackIndex(p, trackId);
  const track = p.tracks[i];
  if (!track) return p;
  const next: Track = { ...track, ...patch };
  if (patch.height !== undefined) {
    next.height = Math.round(Math.min(TRACK_HEIGHT_LIMITS.max, Math.max(TRACK_HEIGHT_LIMITS.min, patch.height)));
  }
  if (patch.name !== undefined) next.name = patch.name.trim() || track.name;
  if ((Object.keys(next) as (keyof Track)[]).every((k) => next[k] === track[k])) return p;
  const tracks = p.tracks.slice();
  tracks[i] = next;
  return { ...p, tracks };
}

// ---------------------------------------------------------------------------
// Project settings

export function renameProject(p: Project, name: string): Project {
  const trimmed = name.trim();
  return !trimmed || trimmed === p.name ? p : { ...p, name: trimmed };
}

export function setAspectRatio(p: Project, aspectRatio: AspectRatio): Project {
  return p.settings.aspectRatio === aspectRatio ? p : { ...p, settings: { ...p.settings, aspectRatio } };
}

/**
 * Changes the frame rate and re-aligns every clip to the new frame grid.
 * Rounding is monotonic, so clips that didn't overlap still don't.
 */
export function setFrameRate(p: Project, frameRate: FrameRate): Project {
  if (p.settings.frameRate === frameRate) return p;
  const tpf = ticksPerFrame(frameRate);
  const clips: Record<string, Clip> = {};
  for (const track of p.tracks) {
    let prevEnd = 0;
    for (const c of clipsOnTrack(p, track.id)) {
      const start = Math.max(prevEnd, snapToFrame(c.start, frameRate));
      let end = Math.max(start + tpf, snapToFrame(clipEnd(c), frameRate));
      let next = reframe(c, start, end);
      if (isMediaClip(next) && next.sourceDuration !== null) {
        end = Math.min(end, start + floorToFrame(Math.floor(maxDurationInSource(next) + 1e-6), frameRate));
        if (end - start < tpf) continue; // can't fit a frame any more
        next = reframe(next, start, end);
      }
      clips[c.id] = fitEdges(next);
      prevEnd = end;
    }
  }
  const markers = sortMarkers(
    p.markers
      .map((m) => ({ ...m, time: snapToFrame(m.time, frameRate) }))
      .filter((m, i, list) => list.findIndex((o) => o.time === m.time) === i),
  );
  return { ...p, settings: { ...p.settings, frameRate }, clips, markers };
}

// ---------------------------------------------------------------------------
// Clip properties, keyframes, effects, transitions, audio, speed

/** Which animated value an edit addresses: a built-in parameter or an effect parameter. */
export type ParamTarget = { param: ClipParam } | { effectId: string; param: string };

const isEffectTarget = (t: ParamTarget): t is { effectId: string; param: string } => "effectId" in t;

export function getAnimated(c: Clip, target: ParamTarget): AnimatedValue {
  if (isEffectTarget(target)) {
    const e = c.effects.find((x) => x.id === target.effectId);
    return e?.params[target.param] ?? { value: 0, keyframes: [] };
  }
  return c.params[target.param] ?? { value: CLIP_PARAMS[target.param].default, keyframes: [] };
}

function putAnimated(c: Clip, target: ParamTarget, av: AnimatedValue): Clip {
  if (isEffectTarget(target)) {
    return {
      ...c,
      effects: c.effects.map((e) => (e.id === target.effectId ? { ...e, params: { ...e.params, [target.param]: av } } : e)),
    };
  }
  return { ...c, params: { ...c.params, [target.param]: av } };
}

function hasTarget(c: Clip, target: ParamTarget): boolean {
  if (!isEffectTarget(target)) return target.param !== "speed" || (isMediaClip(c) && c.kind !== "image");
  return c.effects.some((e) => e.id === target.effectId && target.param in e.params);
}

function updateClips(p: Project, clipIds: Iterable<string>, fn: (c: Clip) => Clip): Project {
  let clips: Record<string, Clip> | null = null;
  for (const id of editableIds(p, clipIds)) {
    const c = p.clips[id] as Clip;
    const next = fn(c);
    if (next === c) continue;
    clips ??= { ...p.clips };
    clips[id] = next;
  }
  return clips ? withClips(p, clips) : p;
}

/** Half a frame: keyframe hit tolerance. */
const tolerance = (p: Project) => ticksPerFrame(p.settings.frameRate) / 2;

/** Clip-relative time for a project time, clamped into the clip and snapped to its frames. */
export function clipTime(p: Project, c: Clip, t: number): number {
  return Math.min(c.duration, Math.max(0, snapToFrame(t, p.settings.frameRate) - c.start));
}

/**
 * Sets a parameter. On an animated value this sets (or adds) the keyframe at
 * project time `t`, as in other editors; otherwise it sets the constant value.
 */
export function setParam(p: Project, clipIds: Iterable<string>, target: ParamTarget, value: number, t: number): Project {
  if (!isEffectTarget(target) && target.param === "speed") {
    let next = p;
    for (const id of editableIds(p, clipIds)) next = setSpeed(next, id, value);
    return next;
  }
  const v = isEffectTarget(target) ? value : clampParam(target.param, value);
  return updateClips(p, clipIds, (c) => {
    if (!hasTarget(c, target)) return c;
    const av = getAnimated(c, target);
    const next = setValueAt(av, clipTime(p, c, t), v, tolerance(p));
    return next === av ? c : putAnimated(c, target, next);
  });
}

/** Adds a keyframe at `t` holding the current value, or removes the keyframe there. */
export function toggleKeyframe(p: Project, clipId: string, target: ParamTarget, t: number): Project {
  return updateClips(p, [clipId], (c) => {
    if (!hasTarget(c, target)) return c;
    const av = getAnimated(c, target);
    const u = clipTime(p, c, t);
    const i = keyframeIndexAt(av, u, tolerance(p));
    return putAnimated(c, target, i >= 0 ? withoutKeyframe(av, i, u) : withKeyframe(av, { time: u, value: valueAt(av, u), easing: "linear" }));
  });
}

export function setKeyframeEasing(p: Project, clipId: string, target: ParamTarget, index: number, easing: EasingCurve): Project {
  return updateClips(p, [clipId], (c) => {
    const av = getAnimated(c, target);
    const k = av.keyframes[index];
    if (!k || k.easing === easing) return c;
    return putAnimated(c, target, { ...av, keyframes: av.keyframes.map((x, i) => (i === index ? { ...x, easing } : x)) });
  });
}

/** Moves a keyframe to clip-relative time `u` (frame-snapped, never onto a neighbour). */
export function moveKeyframe(p: Project, clipId: string, target: ParamTarget, index: number, u: number): Project {
  return updateClips(p, [clipId], (c) => {
    const av = getAnimated(c, target);
    const k = av.keyframes[index];
    if (!k) return c;
    const time = Math.min(c.duration, Math.max(0, snapToFrame(u, p.settings.frameRate)));
    if (time === k.time || av.keyframes.some((x, i) => i !== index && x.time === time)) return c;
    const keyframes = av.keyframes.map((x, i) => (i === index ? { ...x, time } : x)).sort((a, b) => a.time - b.time);
    return putAnimated(c, target, { ...av, keyframes });
  });
}

export function setKeyframeValue(p: Project, clipId: string, target: ParamTarget, index: number, value: number): Project {
  const v = isEffectTarget(target) ? value : clampParam(target.param, value);
  return updateClips(p, [clipId], (c) => {
    const av = getAnimated(c, target);
    const k = av.keyframes[index];
    if (!k || k.value === v) return c;
    return putAnimated(c, target, { ...av, keyframes: av.keyframes.map((x, i) => (i === index ? { ...x, value: v } : x)) });
  });
}

export function removeKeyframe(p: Project, clipId: string, target: ParamTarget, index: number): Project {
  return updateClips(p, [clipId], (c) => {
    const av = getAnimated(c, target);
    const k = av.keyframes[index];
    return k ? putAnimated(c, target, withoutKeyframe(av, index, k.time)) : c;
  });
}

/** Removes all keyframes, keeping the value the curve had at project time `t`. */
export function clearKeyframes(p: Project, clipId: string, target: ParamTarget, t: number): Project {
  return updateClips(p, [clipId], (c) => {
    const av = getAnimated(c, target);
    if (av.keyframes.length === 0) return c;
    const next = { value: valueAt(av, clipTime(p, c, t)), keyframes: [] };
    if (!isEffectTarget(target) && target.param === "speed") return applySpeedCurve(p, c, next);
    return putAnimated(c, target, next);
  });
}

export interface ClipPatch {
  crop?: Crop;
  flipH?: boolean;
  flipV?: boolean;
}

export function updateClipProps(p: Project, clipIds: Iterable<string>, patch: ClipPatch): Project {
  return updateClips(p, clipIds, (c) => {
    let next: Clip = c;
    if (patch.crop) {
      const f = (v: number) => Math.min(0.9, Math.max(0, v));
      let { left, top, right, bottom } = { left: f(patch.crop.left), top: f(patch.crop.top), right: f(patch.crop.right), bottom: f(patch.crop.bottom) };
      // Always keep at least 5% of the picture.
      if (left + right > 0.95) right = 0.95 - left;
      if (top + bottom > 0.95) bottom = 0.95 - top;
      const crop = { left, top, right, bottom };
      if (Object.entries(crop).some(([k, v]) => c.crop[k as keyof Crop] !== v)) next = { ...next, crop };
    }
    if (patch.flipH !== undefined && patch.flipH !== c.flipH) next = { ...next, flipH: patch.flipH };
    if (patch.flipV !== undefined && patch.flipV !== c.flipV) next = { ...next, flipV: patch.flipV };
    return next;
  });
}

export function updateAudio(p: Project, clipIds: Iterable<string>, patch: Partial<AudioSettings>): Project {
  const fps = p.settings.frameRate;
  return updateClips(p, clipIds, (c) => {
    if (!isMediaClip(c) || c.kind === "image") return c;
    const a = { ...c.audio, ...patch };
    a.fadeIn = Math.min(c.duration, Math.max(0, snapToFrame(a.fadeIn, fps)));
    a.fadeOut = Math.min(c.duration - a.fadeIn, Math.max(0, snapToFrame(a.fadeOut, fps)));
    if (a.fadeIn === c.audio.fadeIn && a.fadeOut === c.audio.fadeOut && a.muted === c.audio.muted) return c;
    return { ...c, audio: a };
  });
}

export function addEffect(p: Project, clipId: string, effect: Effect): Project {
  return updateClips(p, [clipId], (c) => (c.effects.some((e) => e.id === effect.id) ? c : { ...c, effects: [...c.effects, effect] }));
}

export function removeEffect(p: Project, clipId: string, effectId: string): Project {
  return updateClips(p, [clipId], (c) =>
    c.effects.some((e) => e.id === effectId) ? { ...c, effects: c.effects.filter((e) => e.id !== effectId) } : c,
  );
}

export function setEffectEnabled(p: Project, clipId: string, effectId: string, enabled: boolean): Project {
  return updateClips(p, [clipId], (c) => {
    const e = c.effects.find((x) => x.id === effectId);
    if (!e || e.enabled === enabled) return c;
    return { ...c, effects: c.effects.map((x) => (x.id === effectId ? { ...x, enabled } : x)) };
  });
}

/** Moves an effect one place earlier (-1) or later (+1) in the processing order. */
export function moveEffect(p: Project, clipId: string, effectId: string, delta: -1 | 1): Project {
  return updateClips(p, [clipId], (c) => {
    const i = c.effects.findIndex((x) => x.id === effectId);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= c.effects.length) return c;
    const effects = [...c.effects];
    [effects[i], effects[j]] = [effects[j] as Effect, effects[i] as Effect];
    return { ...c, effects };
  });
}

/** Sets or removes a transition; its length is fitted to the clip (and to the other edge's transition). */
export function setTransition(p: Project, clipId: string, edge: "in" | "out", transition: Transition | null): Project {
  const fps = p.settings.frameRate;
  const tpf = ticksPerFrame(fps);
  return updateClips(p, [clipId], (c) => {
    const key = edge === "in" ? "transitionIn" : "transitionOut";
    const other = (edge === "in" ? c.transitionOut : c.transitionIn)?.duration ?? 0;
    if (!transition) return c[key] ? { ...c, [key]: null } : c;
    const room = c.duration - other;
    if (room < tpf) return c;
    const duration = Math.min(room, Math.max(tpf, snapToFrame(transition.duration, fps)));
    const t = { ...transition, duration };
    const cur = c[key];
    if (cur && cur.type === t.type && cur.duration === t.duration && cur.direction === t.direction) return c;
    return { ...c, [key]: t };
  });
}

/**
 * Replaces the speed curve, retiming the clip. Other keyframes keep their
 * place in the content (their times scale with the duration).
 */
function applySpeedCurve(p: Project, c: Clip, speed: AnimatedValue, duration?: number): Clip {
  if (!isMediaClip(c) || c.kind === "image") return c;
  const fps = p.settings.frameRate;
  const tpf = ticksPerFrame(fps);
  const others = clipsOnTrack(p, c.trackId).filter((o) => o.id !== c.id && o.start >= clipEnd(c));
  const room = Math.min(Infinity, ...others.map((o) => o.start)) - c.start;
  const wanted = Math.max(tpf, Math.min(room, floorToFrame(duration ?? c.duration, fps)));
  // The speed curve's keyframes are relative to the clip's current length; stretch them with it.
  const curveFor = (d: number): AnimatedValue =>
    speed.keyframes.length === 0 ? speed : scaleAnimated(speed, d / c.duration, d);
  const at = (d: number): MediaClip => ({ ...c, params: { ...c.params, speed: curveFor(d) }, duration: d });
  const fits = (d: number) =>
    c.sourceDuration === null ||
    (direction(c) > 0
      ? c.sourceIn + sourceOffset(at(d), d) <= c.sourceDuration + 0.5
      : c.sourceIn - sourceOffset(at(d), d) >= -0.5);
  let dur = wanted;
  if (!fits(dur)) {
    // Largest frame count that fits (sourceOffset grows with d for a stretched curve).
    let lo = 1;
    let hi = Math.round(wanted / tpf);
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (fits(mid * tpf)) lo = mid;
      else hi = mid - 1;
    }
    dur = lo * tpf;
  }
  const next = at(dur);
  const factor = dur / c.duration;
  const { speed: finalSpeed, ...rest } = next.params;
  // Constant speed: other keyframes stay with the content. Ramps keep the clip length.
  const scaled = mapAnimation({ ...next, params: rest }, (av) => scaleAnimated(av, factor, dur));
  return fitEdges({ ...scaled, params: finalSpeed ? { ...scaled.params, speed: finalSpeed } : scaled.params });
}

/** Constant speed. The clip keeps showing the same source span, so its duration changes (limited by the next clip). */
export function setSpeed(p: Project, clipId: string, speed: number): Project {
  const s = Math.min(SPEED_LIMITS.max, Math.max(SPEED_LIMITS.min, speed));
  return updateClips(p, [clipId], (c) => {
    if (!isMediaClip(c) || c.kind === "image") return c;
    const cur = c.params.speed;
    if (cur && cur.keyframes.length === 0 && cur.value === s) return c;
    if (!cur && s === 1) return c;
    const span = sourceSpan(c);
    return applySpeedCurve(p, c, { value: s, keyframes: [] }, span / s);
  });
}

/** Linear speed ramp from `from` to `to` across the clip. Shortened if the source runs out. */
export function setSpeedRamp(p: Project, clipId: string, from: number, to: number): Project {
  const lim = (v: number) => Math.min(SPEED_LIMITS.max, Math.max(SPEED_LIMITS.min, v));
  return updateClips(p, [clipId], (c) => {
    if (!isMediaClip(c) || c.kind === "image") return c;
    const ramp: AnimatedValue = {
      value: lim(from),
      keyframes: [
        { time: 0, value: lim(from), easing: "linear" },
        { time: c.duration, value: lim(to), easing: "linear" },
      ],
    };
    return applySpeedCurve(p, c, ramp);
  });
}

// ---------------------------------------------------------------------------
// Validation

/** Lists every broken invariant (empty = valid). Used by tests and on load. */
export function validateProject(p: Project): string[] {
  const errors: string[] = [];
  const tpf = ticksPerFrame(p.settings.frameRate);
  const trackIds = new Set(p.tracks.map((t) => t.id));
  if (trackIds.size !== p.tracks.length) errors.push("duplicate track ids");
  let seenAudio = false;
  for (const t of p.tracks) {
    if (t.kind === "audio") seenAudio = true;
    else if (seenAudio) errors.push(`video track ${t.id} is below an audio track`);
  }
  for (const [key, c] of Object.entries(p.clips)) {
    const where = `clip ${c.id}`;
    if (key !== c.id) errors.push(`${where}: key mismatch`);
    const track = getTrack(p, c.trackId);
    if (!track) errors.push(`${where}: missing track`);
    else if (!trackAccepts(track, c.kind)) errors.push(`${where}: ${c.kind} clip on ${track.subtitles ? "subtitle" : track.kind} track`);
    if (!Number.isSafeInteger(c.start) || c.start < 0) errors.push(`${where}: bad start ${c.start}`);
    if (!Number.isSafeInteger(c.duration) || c.duration < tpf) errors.push(`${where}: bad duration ${c.duration}`);
    if (c.start % tpf !== 0) errors.push(`${where}: start off frame grid`);
    if (isMediaClip(c)) {
      if (!Number.isSafeInteger(c.sourceIn) || c.sourceIn < 0) errors.push(`${where}: bad sourceIn ${c.sourceIn}`);
      if (c.sourceDuration !== null) {
        if (c.sourceIn > c.sourceDuration) errors.push(`${where}: sourceIn past the end of the source`);
        else if (direction(c) > 0 && Math.round(c.sourceIn + sourceSpan(c)) > c.sourceDuration + 1) {
          errors.push(`${where}: past end of source`);
        } else if (direction(c) < 0 && Math.round(c.sourceIn - sourceSpan(c)) < -1) {
          errors.push(`${where}: reversed past the start of the source`);
        }
      }
      if (c.reversed && c.kind === "image") errors.push(`${where}: a still image can't be reversed`);
      if (c.audio.fadeIn < 0 || c.audio.fadeOut < 0 || c.audio.fadeIn + c.audio.fadeOut > c.duration) {
        errors.push(`${where}: audio fades longer than the clip`);
      }
    }
    const animated = [...Object.values(c.params), ...c.effects.flatMap((e) => Object.values(e.params))];
    for (const av of animated) {
      if (!av) continue;
      for (let i = 0; i < av.keyframes.length; i++) {
        const k = av.keyframes[i] as { time: number };
        if (k.time < 0 || k.time > c.duration) errors.push(`${where}: keyframe outside the clip`);
        if (i > 0 && (av.keyframes[i - 1] as { time: number }).time >= k.time) errors.push(`${where}: keyframes out of order`);
      }
    }
    if ((c.transitionIn?.duration ?? 0) + (c.transitionOut?.duration ?? 0) > c.duration) {
      errors.push(`${where}: transitions longer than the clip`);
    }
  }
  const markerIds = new Set<string>();
  for (let i = 0; i < p.markers.length; i++) {
    const m = p.markers[i] as Marker;
    if (markerIds.has(m.id)) errors.push(`duplicate marker id ${m.id}`);
    markerIds.add(m.id);
    if (!Number.isSafeInteger(m.time) || m.time < 0 || m.time % tpf !== 0) errors.push(`marker ${m.id}: bad time ${m.time}`);
    if (i > 0 && (p.markers[i - 1] as Marker).time > m.time) errors.push("markers out of order");
  }
  for (const t of p.tracks) {
    if (t.subtitles && t.kind !== "video") errors.push(`track ${t.id}: subtitles on an audio track`);
    const list = clipsOnTrack(p, t.id);
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1] as Clip;
      const b = list[i] as Clip;
      if (clipEnd(a) > b.start) errors.push(`overlap on ${t.id}: ${a.id} / ${b.id}`);
    }
  }
  return errors;
}

// ---------------------------------------------------------------------------
// Reverse

/**
 * Plays media clips backwards (or forwards again). The clip keeps the same
 * source range and length; only the direction flips, so `sourceIn` moves to
 * the other end of the range.
 */
export function setReversed(p: Project, clipIds: readonly string[], reversed: boolean): Project {
  return updateClips(p, clipIds, (c) => {
    if (!isMediaClip(c) || c.kind === "image" || c.reversed === reversed) return c;
    const out = sourceOut(c);
    const max = c.sourceDuration ?? Infinity;
    return { ...c, reversed, sourceIn: Math.min(max, Math.max(0, out)) };
  });
}

// ---------------------------------------------------------------------------
// Markers

function sortMarkers(list: Marker[]): Marker[] {
  return [...list].sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
}

export function addMarker(p: Project, time: number, ids: IdFactory = newId, label = "", color: MarkerColor = MARKER_COLORS[0]): Project {
  const t = Math.max(0, snapToFrame(time, p.settings.frameRate));
  if (p.markers.some((m) => m.time === t)) return p;
  const n = p.markers.length + 1;
  return { ...p, markers: sortMarkers([...p.markers, { id: ids(), time: t, label: label || `Marker ${n}`, color }]) };
}

export function updateMarker(p: Project, id: string, patch: Partial<Omit<Marker, "id">>): Project {
  const m = p.markers.find((x) => x.id === id);
  if (!m) return p;
  const next: Marker = {
    ...m,
    ...patch,
    time: patch.time === undefined ? m.time : Math.max(0, snapToFrame(patch.time, p.settings.frameRate)),
    label: patch.label === undefined ? m.label : patch.label.slice(0, 200),
  };
  if (next.time === m.time && next.label === m.label && next.color === m.color) return p;
  return { ...p, markers: sortMarkers(p.markers.map((x) => (x.id === id ? next : x))) };
}

export function removeMarkers(p: Project, ids: readonly string[]): Project {
  const set = new Set(ids);
  if (!p.markers.some((m) => set.has(m.id))) return p;
  return { ...p, markers: p.markers.filter((m) => !set.has(m.id)) };
}

/** The marker strictly after (dir 1) or before (dir −1) time t. */
export function adjacentMarker(p: Project, t: number, dir: 1 | -1): Marker | null {
  const list = dir > 0 ? p.markers : [...p.markers].reverse();
  return list.find((m) => (dir > 0 ? m.time > t : m.time < t)) ?? null;
}
