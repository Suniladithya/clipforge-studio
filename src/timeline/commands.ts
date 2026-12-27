/**
 * Command factories: every user edit is one of these, so it can be undone.
 * Commands that create clips expose the new ids via `created` after running.
 */
import type { TimelineCommand } from "./history";
import type { AspectRatio, Clip, FrameRate, Project, TextStyle, TrackKind } from "./model";
import * as ops from "./operations";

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
        if (track.kind !== trackKind || track.locked) continue;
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
