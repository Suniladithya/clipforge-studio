/**
 * Editing actions shared by the toolbar, keyboard shortcuts, context menus
 * and the media library. Each one builds a command and runs it through the
 * project store, so everything here is undoable.
 */
import * as cmd from "@/timeline/commands";
import { clipEnd, type Clip, type MediaAsset, type TrackKind } from "@/timeline/model";
import { adjacentMarker, clipsAt, createMediaClip, createTextClip, editableIds, projectDuration } from "@/timeline/operations";
import { useProjectStore } from "@/store/projectStore";
import { selectedClipIds, useSelectionStore } from "@/store/selectionStore";
import { useTimelineStore } from "@/store/timelineStore";

const project = () => useProjectStore.getState().project;
const execute = (c: Parameters<ReturnType<typeof useProjectStore.getState>["execute"]>[0]) =>
  useProjectStore.getState().execute(c);
const selected = () => selectedClipIds(useSelectionStore.getState().selection);
const playhead = () => useTimelineStore.getState().playhead;

/** Selected clips that can be edited (exist and are on unlocked tracks). */
export function editableSelection(): string[] {
  return editableIds(project(), selected());
}

/**
 * Splits at the playhead: the selected clips under it, or (with nothing
 * selected) every clip under it on unlocked tracks.
 */
export function splitAtPlayhead(): boolean {
  const sel = selected();
  const at = playhead();
  const p = project();
  const underPlayhead = new Set(clipsAt(p, at).map((c) => c.id));
  const targets = sel.length > 0 ? sel.filter((id) => underPlayhead.has(id)) : null;
  if (targets && targets.length === 0) return false;
  return execute(cmd.splitClipsCommand(targets, at));
}

export function canSplitAtPlayhead(): boolean {
  const p = project();
  const at = playhead();
  const sel = new Set(selected());
  return clipsAt(p, at).some(
    (c) => (sel.size === 0 || sel.has(c.id)) && c.start < at && editableIds(p, [c.id]).length > 0,
  );
}

export function deleteSelected(): boolean {
  const ids = editableSelection();
  return ids.length > 0 && execute(cmd.deleteClipsCommand(ids));
}

export function duplicateSelected(): boolean {
  const ids = editableSelection();
  if (ids.length === 0) return false;
  const c = cmd.duplicateClipsCommand(ids);
  if (!execute(c)) return false;
  useSelectionStore.getState().selectClips(c.created);
  return true;
}

export function selectAllClips(): void {
  useSelectionStore.getState().selectClips(Object.keys(project().clips));
}

/** Adds a text clip at the playhead without overwriting anything. */
export function addTextAtPlayhead(): boolean {
  const fps = project().settings.frameRate;
  const c = cmd.insertClipCommand("video", playhead(), (trackId, start) => createTextClip(trackId, start, fps));
  if (!execute(c)) return false;
  useSelectionStore.getState().selectClips(c.created);
  return true;
}

/** Adds an imported asset at the playhead without overwriting anything. */
export function addAssetAtPlayhead(asset: MediaAsset): boolean {
  const fps = project().settings.frameRate;
  const kind: TrackKind = asset.kind === "audio" ? "audio" : "video";
  const c = cmd.insertClipCommand(kind, playhead(), (trackId, start) =>
    createMediaClip(asset, kind, trackId, start, fps),
  );
  if (!execute(c)) return false;
  useSelectionStore.getState().selectClips(c.created);
  return true;
}

/** Moves the playhead to the previous/next clip edge (for keyboard navigation). */
export function jumpToEdge(direction: -1 | 1): void {
  const at = playhead();
  const edges = new Set<number>([0, projectDuration(project())]);
  for (const c of Object.values(project().clips) as Clip[]) {
    edges.add(c.start);
    edges.add(clipEnd(c));
  }
  const sorted = [...edges].sort((a, b) => a - b);
  const target = direction > 0 ? sorted.find((t) => t > at) : sorted.reverse().find((t) => t < at);
  if (target !== undefined) useTimelineStore.getState().setPlayhead(target);
}

/** Adds a marker at the playhead (one per frame). */
export function addMarkerAtPlayhead(): boolean {
  return execute(cmd.addMarkerCommand(playhead()));
}

/** Moves the playhead to the previous (-1) or next (1) marker. */
export function jumpToMarker(dir: 1 | -1): boolean {
  const m = adjacentMarker(project(), playhead(), dir);
  if (!m) return false;
  useTimelineStore.getState().setPlayhead(m.time);
  return true;
}
