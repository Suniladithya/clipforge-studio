/**
 * Pure timeline operations. Every function takes a Project and returns a new
 * Project (structurally shared), or returns the *same* Project object when the
 * edit is not allowed or changes nothing (locked track, zero move, ...).
 *
 * Invariants maintained by every operation (see validateProject):
 *  - all times are non-negative integer ticks aligned to the project frame grid
 *  - clips are at least one frame long
 *  - clips on the same track never overlap (overlapping edits overwrite, as in an NLE)
 *  - media clips stay inside their source: 0 <= sourceIn, sourceIn + duration <= sourceDuration
 *  - clips only live on tracks that accept their kind
 */
import {
  type AspectRatio,
  type Clip,
  type Effect,
  type FrameRate,
  type MediaAsset,
  type MediaClip,
  type Project,
  type ProjectSettings,
  type TextClip,
  type TextStyle,
  type Track,
  type TrackKind,
  PROJECT_SCHEMA_VERSION,
  clipEnd,
  isMediaClip,
  trackAccepts,
} from "./model";
import { floorToFrame, secondsToTicks, snapToFrame, ticksPerFrame } from "./time";

export type IdFactory = () => string;
export const newId: IdFactory = () => crypto.randomUUID();

export const DEFAULT_TRACK_HEIGHT: Record<TrackKind, number> = { video: 64, audio: 48 };
export const TRACK_HEIGHT_LIMITS = { min: 32, max: 160 } as const;
export const DEFAULT_STILL_SECONDS = 5;
export const DEFAULT_TEXT_STYLE: TextStyle = { content: "Title", fontSize: 64, color: "#ffffff", bold: true };

// ---------------------------------------------------------------------------
// Construction

export function makeTrack(kind: TrackKind, name: string, id: string): Track {
  return { id, kind, name, height: DEFAULT_TRACK_HEIGHT[kind], muted: false, locked: false, hidden: false };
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
    effects: [],
    transitionIn: null,
    transitionOut: null,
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
    effects: [],
    transitionIn: null,
    transitionOut: null,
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

function shiftEffects(effects: Effect[], offset: number, duration: number): Effect[] {
  if (offset === 0 && effects.every((e) => Object.values(e.params).every((v) => v.keyframes.every((k) => k.time <= duration)))) {
    return effects;
  }
  return effects.map((e) => ({
    ...e,
    params: Object.fromEntries(
      Object.entries(e.params).map(([name, v]) => [
        name,
        {
          ...v,
          keyframes: v.keyframes
            .map((k) => ({ ...k, time: k.time - offset }))
            .filter((k) => k.time >= 0 && k.time <= duration),
        },
      ]),
    ),
  }));
}

/**
 * The part [from, to) of a clip, as its own clip: source in point and
 * keyframes are shifted, and transitions only stay on edges that survive.
 */
export function sliceClip(c: Clip, from: number, to: number, id: string): Clip {
  const offset = from - c.start;
  const duration = to - from;
  const base = {
    ...c,
    id,
    start: from,
    duration,
    effects: shiftEffects(c.effects, offset, duration),
    transitionIn: from === c.start ? c.transitionIn : null,
    transitionOut: to === clipEnd(c) ? c.transitionOut : null,
  };
  return isMediaClip(c) ? { ...base, sourceIn: c.sourceDuration === null ? 0 : c.sourceIn + offset } as MediaClip : (base as TextClip);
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
  if (!track || track.locked || !trackAccepts(track.kind, clip.kind) || p.clips[clip.id]) return p;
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
    return t && !t.locked && trackAccepts(t.kind, c.kind) ? t : undefined;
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
    const sourceLimit = media && media.sourceDuration !== null ? c.start - media.sourceIn : 0;
    const lower = Math.max(prevEnd, sourceLimit, 0);
    const upper = end - minDur;
    const newStart = Math.min(Math.max(target, lower), upper);
    if (newStart === c.start) return p;
    return withClips(p, { ...p.clips, [c.id]: sliceClipEdges(c, newStart, end) });
  }

  const nextStart = Math.min(Infinity, ...others.filter((o) => o.start >= end).map((o) => o.start));
  const sourceLimit =
    media && media.sourceDuration !== null
      ? floorToFrame(c.start + media.sourceDuration - media.sourceIn, fps)
      : Infinity;
  const upper = Math.min(nextStart, sourceLimit);
  const lower = c.start + minDur;
  const newEnd = Math.max(Math.min(target, upper), lower);
  if (newEnd === end) return p;
  return withClips(p, { ...p.clips, [c.id]: sliceClipEdges(c, c.start, newEnd) });
}

/** Like sliceClip but also allows *extending* past the current edges (trim outwards). */
function sliceClipEdges(c: Clip, from: number, to: number): Clip {
  const offset = from - c.start;
  const duration = to - from;
  const base = { ...c, start: from, duration, effects: shiftEffects(c.effects, offset, duration) };
  return isMediaClip(c) ? ({ ...base, sourceIn: c.sourceDuration === null ? 0 : c.sourceIn + offset } as MediaClip) : (base as TextClip);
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
  if (patch.fontSize !== undefined) text.fontSize = Math.min(400, Math.max(8, Math.round(patch.fontSize)));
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
      if (isMediaClip(c) && c.sourceDuration !== null) {
        const sourceIn = Math.max(0, c.sourceIn + (start - c.start));
        end = Math.min(end, start + floorToFrame(c.sourceDuration - sourceIn, frameRate));
        if (end - start < tpf) continue; // can't fit a frame any more
        clips[c.id] = { ...c, start, duration: end - start, sourceIn };
      } else {
        clips[c.id] = { ...c, start, duration: end - start };
      }
      prevEnd = end;
    }
  }
  return { ...p, settings: { ...p.settings, frameRate }, clips };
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
    else if (!trackAccepts(track.kind, c.kind)) errors.push(`${where}: ${c.kind} clip on ${track.kind} track`);
    if (!Number.isSafeInteger(c.start) || c.start < 0) errors.push(`${where}: bad start ${c.start}`);
    if (!Number.isSafeInteger(c.duration) || c.duration < tpf) errors.push(`${where}: bad duration ${c.duration}`);
    if (c.start % tpf !== 0) errors.push(`${where}: start off frame grid`);
    if (isMediaClip(c)) {
      if (!Number.isSafeInteger(c.sourceIn) || c.sourceIn < 0) errors.push(`${where}: bad sourceIn ${c.sourceIn}`);
      if (c.sourceDuration !== null && c.sourceIn + c.duration > c.sourceDuration) {
        errors.push(`${where}: past end of source`);
      }
    }
  }
  for (const t of p.tracks) {
    const list = clipsOnTrack(p, t.id);
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1] as Clip;
      const b = list[i] as Clip;
      if (clipEnd(a) > b.start) errors.push(`overlap on ${t.id}: ${a.id} / ${b.id}`);
    }
  }
  return errors;
}
