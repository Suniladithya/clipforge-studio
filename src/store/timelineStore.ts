import { create } from "zustand";
import { clamp } from "@/lib/time";
import type { Track, TrackKind } from "@/types/project";
import { useSelectionStore } from "./selectionStore";

export const ZOOM_LIMITS = { min: 4, max: 240, initial: 40 } as const; // pixels per second

/** Visible timeline length until real clips define the project duration. */
export const MIN_TIMELINE_SECONDS = 600;

type TrackFlag = "muted" | "locked" | "hidden";

interface TimelineState {
  tracks: Track[];
  /** Horizontal zoom in pixels per second. */
  pxPerSecond: number;
  playheadSeconds: number;
  addTrack: (kind: TrackKind) => void;
  removeTrack: (id: string) => void;
  toggleTrackFlag: (id: string, flag: TrackFlag) => void;
  setZoom: (pxPerSecond: number) => void;
  setPlayhead: (seconds: number) => void;
}

let nextId = 1;
const makeTrack = (kind: TrackKind, index: number): Track => ({
  id: `track-${nextId++}`,
  kind,
  name: `${kind === "video" ? "Video" : "Audio"} ${index}`,
  muted: false,
  locked: false,
  hidden: false,
});

export const useTimelineStore = create<TimelineState>()((set, get) => ({
  tracks: [makeTrack("video", 1), makeTrack("audio", 1)],
  pxPerSecond: ZOOM_LIMITS.initial,
  playheadSeconds: 0,

  addTrack: (kind) => {
    const { tracks } = get();
    const track = makeTrack(kind, tracks.filter((t) => t.kind === kind).length + 1);
    // Video tracks stack above existing video tracks; audio goes to the bottom.
    set({ tracks: kind === "video" ? [track, ...tracks] : [...tracks, track] });
    useSelectionStore.getState().select({ kind: "track", id: track.id });
  },

  removeTrack: (id) => {
    set((state) => ({ tracks: state.tracks.filter((t) => t.id !== id) }));
    useSelectionStore.getState().clearIf("track", id);
  },

  toggleTrackFlag: (id, flag) =>
    set((state) => ({
      tracks: state.tracks.map((t) => (t.id === id ? { ...t, [flag]: !t[flag] } : t)),
    })),

  setZoom: (px) => set({ pxPerSecond: clamp(px, ZOOM_LIMITS.min, ZOOM_LIMITS.max) }),

  setPlayhead: (seconds) => set({ playheadSeconds: clamp(seconds, 0, MIN_TIMELINE_SECONDS) }),
}));
