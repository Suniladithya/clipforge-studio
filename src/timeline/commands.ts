/**
 * Command factories: every user edit is one of these, so it can be undone.
 * Commands that create clips expose the new ids via `created` after running.
 */
import type { TimelineCommand } from "./history";
import type {
  AspectRatio,
  AudioSettings,
  Clip,
  EasingCurve,
  Effect,
  FrameRate,
  Marker,
  Project,
  TextStyle,
  TrackKind,
  Transition,
} from "./model";
import * as ops from "./operations";
import type { Cue } from "./srt";
import * as subs from "./subtitles";

const plural = (n: number, word: string) => (n === 1 ? word : `${word}s`);

export interface CreatingCommand extends TimelineCommand {
  /** Ids created by the last execute(). */
  readonly created: readonly string[];
}

export function addClipCommand(clip: Clip): TimelineCommand {
  return { label: `Add ${clip.kind} clip`, execute: (p) => ops.addClip(p, clip) };
}

/** Adds a clip on a brand-new track (used when dropping below the last track). */
export function addClipOnNewTrackCommand(trackKind: TrackKind, makeClip: (trackId: string) => Clip | null): TimelineCommand {
  return {
    label: `Add ${trackKind} track and clip`,
    execute: (p) => {
      const { project, trackId } = ops.addTrack(p, trackKind);
      const clip = makeClip(trackId);
      if (!clip) return p;
      const next = ops.addClip(project, clip);
      return next === project ? p : next;
    },
  };
}

/**
 * Places a new clip at `start` without overwriting anything: on the first
 * unlocked track of the right kind (top to bottom) that is free there, or on
 * a new track if none is.
 */
export function insertClipCommand(
  trackKind: TrackKind,
  start: number,
  makeClip: (trackId: string, start: number) => Clip | null,
): CreatingCommand {
  let created: string[] = [];
  return {
    label: "Add clip",
    get created() {
      return created;
    },
    execute: (p) => {
      created = [];
      for (const track of p.tracks) {
        if (track.kind !== trackKind || track.locked || track.subtitles) continue;
        const clip = makeClip(track.id, start);
        if (!clip) return p;
        if (ops.findFreeSlot(p, track.id, clip.start, clip.duration) !== clip.start) continue;
        const next = ops.addClip(p, clip);
        if (next !== p) created = [clip.id];
        return next;
      }
      const { project, trackId } = ops.addTrack(p, trackKind);
      const clip = makeClip(trackId, start);
      if (!clip) return p;
      const next = ops.addClip(project, clip);
      if (next === project) return p;
      created = [clip.id];
      return next;
    },
  };
}

export function moveClipsCommand(ids: readonly string[], delta: number, trackOffset: number): TimelineCommand {
  return {
    label: `Move ${plural(ids.length, "clip")}`,
    execute: (p) => ops.moveClips(p, ids, delta, trackOffset),
  };
}

export function trimClipCommand(id: string, edge: "start" | "end", to: number): TimelineCommand {
  return { label: "Trim clip", execute: (p) => ops.trimClip(p, id, edge, to) };
}

export function splitClipsCommand(ids: readonly string[] | null, at: number): CreatingCommand {
  let created: string[] = [];
  return {
    label: "Split",
    get created() {
      return created;
    },
    execute: (p) => {
      const r = ops.splitClips(p, ids, at);
      created = r.created;
      return r.project;
    },
  };
}

export function deleteClipsCommand(ids: readonly string[]): TimelineCommand {
  return { label: `Delete ${plural(ids.length, "clip")}`, execute: (p) => ops.deleteClips(p, ids) };
}

export function duplicateClipsCommand(ids: readonly string[]): CreatingCommand {
  let created: string[] = [];
  return {
    label: `Duplicate ${plural(ids.length, "clip")}`,
    get created() {
      return created;
    },
    execute: (p) => {
      const r = ops.duplicateClips(p, ids);
      created = r.created;
      return r.project;
    },
  };
}

export function updateTextCommand(id: string, patch: Partial<TextStyle>): TimelineCommand {
  return { label: "Edit text", mergeKey: `text:${id}`, execute: (p) => ops.updateText(p, id, patch) };
}

export function renameClipCommand(id: string, name: string): TimelineCommand {
  return { label: "Rename clip", execute: (p) => ops.renameClip(p, id, name) };
}

export function addTrackCommand(kind: TrackKind): CreatingCommand {
  let created: string[] = [];
  return {
    label: `Add ${kind} track`,
    get created() {
      return created;
    },
    execute: (p) => {
      const r = ops.addTrack(p, kind);
      created = [r.trackId];
      return r.project;
    },
  };
}

export function removeTrackCommand(id: string): TimelineCommand {
  return { label: "Delete track", execute: (p) => ops.removeTrack(p, id) };
}

export function updateTrackCommand(id: string, patch: ops.TrackPatch, label = "Change track"): TimelineCommand {
  return { label, execute: (p) => ops.updateTrack(p, id, patch) };
}

export function setAspectRatioCommand(ratio: AspectRatio): TimelineCommand {
  return { label: "Change aspect ratio", execute: (p) => ops.setAspectRatio(p, ratio) };
}

export function setFrameRateCommand(fps: FrameRate): TimelineCommand {
  return { label: "Change frame rate", execute: (p) => ops.setFrameRate(p, fps) };
}

export function renameProjectCommand(name: string): TimelineCommand {
  return { label: "Rename project", mergeKey: "project-name", execute: (p: Project) => ops.renameProject(p, name) };
}

// ---- clip properties, keyframes, effects, transitions, audio, speed ----------

const targetKey = (t: ops.ParamTarget) => ("effectId" in t ? `${t.effectId}.${t.param}` : t.param);

/** Slider edits of one parameter merge into one undo step while dragging. */
export function setParamCommand(ids: readonly string[], target: ops.ParamTarget, value: number, at: number, label: string): TimelineCommand {
  return {
    label: `Change ${label.toLowerCase()}`,
    mergeKey: `param:${ids.join(",")}:${targetKey(target)}:${at}`,
    execute: (p) => ops.setParam(p, ids, target, value, at),
  };
}

export function toggleKeyframeCommand(id: string, target: ops.ParamTarget, at: number): TimelineCommand {
  return { label: "Toggle keyframe", execute: (p) => ops.toggleKeyframe(p, id, target, at) };
}

export function setKeyframeEasingCommand(id: string, target: ops.ParamTarget, index: number, easing: EasingCurve): TimelineCommand {
  return { label: "Change keyframe easing", execute: (p) => ops.setKeyframeEasing(p, id, target, index, easing) };
}

export function moveKeyframeCommand(id: string, target: ops.ParamTarget, index: number, to: number): TimelineCommand {
  return { label: "Move keyframe", execute: (p) => ops.moveKeyframe(p, id, target, index, to) };
}

export function setKeyframeValueCommand(id: string, target: ops.ParamTarget, index: number, value: number): TimelineCommand {
  return {
    label: "Change keyframe value",
    mergeKey: `kfv:${id}:${targetKey(target)}:${index}`,
    execute: (p) => ops.setKeyframeValue(p, id, target, index, value),
  };
}

export function removeKeyframeCommand(id: string, target: ops.ParamTarget, index: number): TimelineCommand {
  return { label: "Delete keyframe", execute: (p) => ops.removeKeyframe(p, id, target, index) };
}

export function clearKeyframesCommand(id: string, target: ops.ParamTarget, at: number): TimelineCommand {
  return { label: "Remove animation", execute: (p) => ops.clearKeyframes(p, id, target, at) };
}

export function updateClipPropsCommand(ids: readonly string[], patch: ops.ClipPatch, label: string): TimelineCommand {
  return { label, mergeKey: patch.crop ? `crop:${ids.join(",")}` : undefined, execute: (p) => ops.updateClipProps(p, ids, patch) };
}

export function updateAudioCommand(ids: readonly string[], patch: Partial<AudioSettings>, label: string): TimelineCommand {
  const merge = patch.muted === undefined ? `audio:${ids.join(",")}:${Object.keys(patch).join(",")}` : undefined;
  return { label, mergeKey: merge, execute: (p) => ops.updateAudio(p, ids, patch) };
}

export function addEffectCommand(id: string, effect: Effect, label: string): TimelineCommand {
  return { label: `Add ${label.toLowerCase()}`, execute: (p) => ops.addEffect(p, id, effect) };
}

export function removeEffectCommand(id: string, effectId: string): TimelineCommand {
  return { label: "Remove effect", execute: (p) => ops.removeEffect(p, id, effectId) };
}

export function setEffectEnabledCommand(id: string, effectId: string, enabled: boolean): TimelineCommand {
  return { label: enabled ? "Enable effect" : "Disable effect", execute: (p) => ops.setEffectEnabled(p, id, effectId, enabled) };
}

export function moveEffectCommand(id: string, effectId: string, delta: -1 | 1): TimelineCommand {
  return { label: "Reorder effects", execute: (p) => ops.moveEffect(p, id, effectId, delta) };
}

export function setTransitionCommand(id: string, edge: "in" | "out", transition: Transition | null): TimelineCommand {
  return {
    label: transition ? "Change transition" : "Remove transition",
    mergeKey: transition ? `transition:${id}:${edge}` : undefined,
    execute: (p) => ops.setTransition(p, id, edge, transition),
  };
}

export function setSpeedCommand(id: string, speed: number): TimelineCommand {
  return { label: "Change speed", mergeKey: `speed:${id}`, execute: (p) => ops.setSpeed(p, id, speed) };
}

export function setSpeedRampCommand(id: string, from: number, to: number): TimelineCommand {
  return { label: "Speed ramp", mergeKey: `ramp:${id}`, execute: (p) => ops.setSpeedRamp(p, id, from, to) };
}

export function setReversedCommand(ids: readonly string[], reversed: boolean): TimelineCommand {
  return {
    label: reversed ? `Reverse ${plural(ids.length, "clip")}` : `Play ${plural(ids.length, "clip")} forwards`,
    execute: (p) => ops.setReversed(p, ids, reversed),
  };
}

// ---- markers ---------------------------------------------------------------------

export function addMarkerCommand(at: number): CreatingCommand {
  let created: string[] = [];
  return {
    label: "Add marker",
    get created() {
      return created;
    },
    execute: (p) => {
      const before = new Set(p.markers.map((m) => m.id));
      const next = ops.addMarker(p, at);
      created = next.markers.filter((m) => !before.has(m.id)).map((m) => m.id);
      return next;
    },
  };
}

export function updateMarkerCommand(id: string, patch: Partial<Omit<Marker, "id">>, label = "Change marker"): TimelineCommand {
  return { label, execute: (p) => ops.updateMarker(p, id, patch) };
}

export function removeMarkersCommand(ids: readonly string[]): TimelineCommand {
  return { label: ids.length === 1 ? "Delete marker" : "Delete markers", execute: (p) => ops.removeMarkers(p, ids) };
}

// ---- subtitles ------------------------------------------------------------------------

export function addSubtitleTrackCommand(): CreatingCommand {
  let created: string[] = [];
  return {
    label: "Add subtitle track",
    get created() {
      return created;
    },
    execute: (p) => {
      const r = subs.addSubtitleTrack(p);
      created = [r.trackId];
      return r.project;
    },
  };
}

export function addCueCommand(trackId: string, at: number, text?: string): CreatingCommand {
  let created: string[] = [];
  return {
    label: "Add subtitle",
    get created() {
      return created;
    },
    execute: (p) => {
      const r = subs.addCue(p, trackId, at, text);
      created = r ? [r.clipId] : [];
      return r ? r.project : p;
    },
  };
}

export function updateCueCommand(id: string, patch: { start?: number; end?: number; text?: string }, label = "Edit subtitle"): TimelineCommand {
  return { label, execute: (p) => subs.updateCue(p, id, patch) };
}

export function setSubtitleStyleCommand(trackId: string, patch: Partial<TextStyle>, y?: number): TimelineCommand {
  return { label: "Style subtitles", execute: (p) => subs.setSubtitleStyle(p, trackId, patch, y) };
}

export function importCuesCommand(trackId: string, cues: readonly Cue[], mode: "replace" | "append"): TimelineCommand & { added: number } {
  let added = 0;
  return {
    label: "Import subtitles",
    get added() {
      return added;
    },
    execute: (p) => {
      const r = subs.importCues(p, trackId, cues, mode);
      added = r.added;
      return r.project;
    },
  };
}
