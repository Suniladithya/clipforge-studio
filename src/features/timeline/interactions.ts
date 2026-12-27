/**
 * Pointer interactions on the timeline. Each gesture previews its command as
 * a draft (see timelineStore) and commits it as one undoable edit on release.
 * Escape cancels any gesture.
 */
import type { PointerEvent as ReactPointerEvent } from "react";
import { create } from "zustand";
import {
  addClipCommand,
  addClipOnNewTrackCommand,
  moveClipsCommand,
  trimClipCommand,
  updateTrackCommand,
} from "@/timeline/commands";
import { clipEnd, type MediaAsset, type Track, type TrackKind } from "@/timeline/model";
import { createMediaClip, editableIds, newId, trackIndex } from "@/timeline/operations";
import { collectSnapPoints, snapMoveDelta, snapValue } from "@/timeline/snapping";
import { useProjectStore } from "@/store/projectStore";
import { selectedClipIds, useSelectionStore } from "@/store/selectionStore";
import { pxPerTick, useTimelineStore } from "@/store/timelineStore";
import { clientToContent, getViewport, trackIndexAtY, trackTops } from "./geometry";
import { SNAP_PX, startPointerDrag, type DragPoint } from "./pointerDrag";

const view = () => useTimelineStore.getState();
const sel = () => useSelectionStore.getState();
const projectNow = () => useProjectStore.getState().project;

/** Snapping is on when the toggle is on, inverted while Alt is held. */
const snapOn = (p: DragPoint) => view().snapping !== p.altKey;
const snapThreshold = () => SNAP_PX / pxPerTick(view().pxPerSecond);

// ---------------------------------------------------------------------------
// Clip selection + move

export function beginClipPointer(e: ReactPointerEvent, clipId: string): void {
  if (e.button !== 0) return;
  e.stopPropagation();
  const before = selectedClipIds(sel().selection);
  const wasSelected = before.includes(clipId);

  if (e.ctrlKey || e.metaKey) {
    sel().selectClips([clipId], "toggle");
    return;
  }
  if (e.shiftKey) sel().selectClips([clipId], "add");
  else if (!wasSelected) sel().selectClips([clipId]);

  const project = projectNow();
  const ids = editableIds(project, selectedClipIds(sel().selection));
  const anchor = project.clips[clipId];
  const origin = clientToContent(e.clientX, e.clientY);
  if (!anchor || !origin || !ids.includes(clipId)) return; // locked track: select only

  const clips = ids.map((id) => project.clips[id]!);
  const points = collectSnapPoints(project, new Set(ids), view().playhead);
  const startRow = trackIndex(project, anchor.trackId);
  const shiftAtStart = e.shiftKey;

  startPointerDrag(e, {
    onMove: (p) => {
      const pos = clientToContent(p.clientX, p.clientY);
      if (!pos) return;
      document.body.style.cursor = "grabbing";
      let delta = Math.round((pos.x - origin.x) / pxPerTick(view().pxPerSecond));
      let snapAt: number | null = null;
      if (snapOn(p)) {
        const s = snapMoveDelta(clips, delta, points, snapThreshold());
        delta = s.value;
        snapAt = s.target;
      }
      const offset = trackIndexAtY(project.tracks, pos.y) - startRow;
      view().setDraft(moveClipsCommand(ids, delta, offset), snapAt);
    },
    onEnd: (committed, moved) => {
      if (moved && committed) view().commitDraft();
      else view().setDraft(null);
      // Plain click on one of several selected clips selects just that clip.
      if (!moved && committed && !shiftAtStart && wasSelected && before.length > 1) sel().selectClips([clipId]);
    },
  });
}

// ---------------------------------------------------------------------------
// Trim

export function beginTrim(e: ReactPointerEvent, clipId: string, edge: "start" | "end"): void {
  if (e.button !== 0) return;
  e.stopPropagation();
  const project = projectNow();
  const clip = project.clips[clipId];
  const origin = clientToContent(e.clientX, e.clientY);
  if (!clip || !origin || editableIds(project, [clipId]).length === 0) return;
  if (!selectedClipIds(sel().selection).includes(clipId)) sel().selectClips([clipId]);

  const edgeTicks = edge === "start" ? clip.start : clipEnd(clip);
  const points = collectSnapPoints(project, new Set([clipId]), view().playhead);

  startPointerDrag(
    e,
    {
      onMove: (p) => {
        const pos = clientToContent(p.clientX, p.clientY);
        if (!pos) return;
        document.body.style.cursor = "ew-resize";
        let to = Math.round(edgeTicks + (pos.x - origin.x) / pxPerTick(view().pxPerSecond));
        let snapAt: number | null = null;
        if (snapOn(p)) {
          const s = snapValue(points, to, snapThreshold());
          to = s.value;
          snapAt = s.target;
        }
        view().setDraft(trimClipCommand(clipId, edge, to), snapAt);
      },
      onEnd: (committed, moved) => {
        if (moved && committed) view().commitDraft();
        else view().setDraft(null);
      },
    },
    { threshold: 1 },
  );
}

// ---------------------------------------------------------------------------
// Empty-area click (seek + deselect) and marquee selection

export function beginLanePointer(e: ReactPointerEvent): void {
  if (e.button !== 0) return;
  const origin = clientToContent(e.clientX, e.clientY);
  if (!origin) return;
  const additive = e.shiftKey || e.ctrlKey || e.metaKey;
  const base = additive ? selectedClipIds(sel().selection) : [];

  startPointerDrag(e, {
    onMove: (p) => {
      const pos = clientToContent(p.clientX, p.clientY);
      if (!pos) return;
      const m = {
        x0: Math.min(origin.x, pos.x),
        x1: Math.max(origin.x, pos.x),
        y0: Math.min(origin.y, pos.y),
        y1: Math.max(origin.y, pos.y),
      };
      view().setMarquee(m);
      const project = projectNow();
      const ppt = pxPerTick(view().pxPerSecond);
      const { tops } = trackTops(project.tracks);
      const rowOf = new Map(project.tracks.map((t, i) => [t.id, i]));
      const hits: string[] = [];
      for (const c of Object.values(project.clips)) {
        const row = rowOf.get(c.trackId);
        if (row === undefined) continue;
        const top = tops[row]!;
        const bottom = top + project.tracks[row]!.height;
        if (c.start * ppt < m.x1 && clipEnd(c) * ppt > m.x0 && top < m.y1 && bottom > m.y0) hits.push(c.id);
      }
      sel().selectClips([...base, ...hits]);
    },
    onEnd: (committed, moved) => {
      view().setMarquee(null);
      if (!moved && committed) {
        if (!additive) sel().select(null);
        view().setPlayhead(Math.max(0, origin.x) / pxPerTick(view().pxPerSecond));
      }
    },
  });
}

// ---------------------------------------------------------------------------
// Track height

export function beginTrackResize(e: ReactPointerEvent, track: Track): void {
  if (e.button !== 0) return;
  e.stopPropagation();
  e.preventDefault();
  const startY = e.clientY;
  startPointerDrag(
    e,
    {
      onMove: (p) => {
        document.body.style.cursor = "ns-resize";
        view().setDraft(updateTrackCommand(track.id, { height: track.height + p.clientY - startY }, "Resize track"));
      },
      onEnd: (committed, moved) => {
        if (moved && committed) view().commitDraft();
        else view().setDraft(null);
      },
    },
    { threshold: 1, autoScroll: false },
  );
}

// ---------------------------------------------------------------------------
// Drag an asset from the media library onto the timeline

export interface AssetDragState {
  asset: MediaAsset | null;
  x: number;
  y: number;
  /** What releasing will do, e.g. "Video 1" / "New audio track"; null = can't drop here. */
  target: string | null;
}

export const useAssetDragStore = create<AssetDragState>()(() => ({ asset: null, x: 0, y: 0, target: null }));

export function beginAssetDrag(e: ReactPointerEvent, asset: MediaAsset): void {
  if (e.button !== 0 || asset.status !== "ready") return;
  const clipId = newId(); // same id for preview and commit, so we can select it after

  const over = (p: DragPoint): string | null => {
    const vp = getViewport();
    const pos = clientToContent(p.clientX, p.clientY);
    if (!vp || !pos) return null;
    const r = vp.getBoundingClientRect();
    if (p.clientX < r.left || p.clientX > r.right || p.clientY < r.top || p.clientY > r.bottom || pos.x < 0) {
      return null;
    }
    const project = projectNow();
    const fps = project.settings.frameRate;
    const ppt = pxPerTick(view().pxPerSecond);
    const { total } = trackTops(project.tracks);
    const points = collectSnapPoints(project, new Set(), view().playhead);
    const at = Math.max(0, Math.round(pos.x / ppt));

    // Snap the dropped clip's start or end, like a move.
    const place = (kind: TrackKind, trackId: string) => {
      const clip = createMediaClip(asset, kind, trackId, at, fps, () => clipId);
      if (!clip || !snapOn(p)) return { clip, snapAt: null };
      const s = snapMoveDelta([clip], 0, points, snapThreshold());
      return { clip: { ...clip, start: Math.max(0, clip.start + s.value) }, snapAt: s.target };
    };

    if (pos.y >= 0 && pos.y < total) {
      const track = project.tracks[trackIndexAtY(project.tracks, pos.y)]!;
      const { clip, snapAt } = place(track.kind, track.id);
      if (!clip || track.locked) return null;
      view().setDraft(addClipCommand(clip), snapAt);
      return track.name;
    }
    if (pos.y >= total) {
      const kind: TrackKind = asset.kind === "audio" ? "audio" : "video";
      const probe = place(kind, "probe");
      if (!probe.clip) return null;
      const start = probe.clip.start;
      view().setDraft(
        addClipOnNewTrackCommand(kind, (trackId) => {
          const c = createMediaClip(asset, kind, trackId, start, fps, () => clipId);
          return c && { ...c, start };
        }),
        probe.snapAt,
      );
      return `New ${kind} track`;
    }
    return null;
  };

  startPointerDrag(
    e,
    {
      onMove: (p) => {
        const target = over(p);
        if (target === null) view().setDraft(null);
        document.body.style.cursor = target ? "copy" : "no-drop";
        useAssetDragStore.setState({ asset, x: p.clientX, y: p.clientY, target });
      },
      onEnd: (committed) => {
        useAssetDragStore.setState({ asset: null, target: null });
        if (committed && view().draft && view().commitDraft()) sel().selectClips([clipId]);
        else view().setDraft(null);
      },
    },
    { threshold: 4 },
  );
}
