import { create } from "zustand";
import { persist } from "zustand/middleware";

export const PLAYBACK_SPEEDS = [0.25, 0.5, 1, 1.5, 2] as const;
export type PlaybackSpeed = (typeof PLAYBACK_SPEEDS)[number];

/** Canvas resolution relative to the project's output resolution. */
export const PREVIEW_RESOLUTIONS = { full: 1, half: 0.5, quarter: 0.25 } as const;
export type PreviewResolution = keyof typeof PREVIEW_RESOLUTIONS;

/** "fit" fills the monitor; a number is a percentage of the output resolution. */
export type PreviewZoom = "fit" | 25 | 50 | 100 | 200;
export const PREVIEW_ZOOMS: readonly PreviewZoom[] = ["fit", 25, 50, 100, 200];

/** What Play covers: the whole timeline, or only the selected clips (solo). */
export type PlaybackScope = "timeline" | "selection";

interface PlaybackState {
  playing: boolean;
  speed: PlaybackSpeed;
  resolution: PreviewResolution;
  zoom: PreviewZoom;
  scope: PlaybackScope;
  setPlaying: (playing: boolean) => void;
  setSpeed: (speed: PlaybackSpeed) => void;
  setResolution: (resolution: PreviewResolution) => void;
  setZoom: (zoom: PreviewZoom) => void;
  setScope: (scope: PlaybackScope) => void;
}

/** Preview/playback view state. Not part of the project; preferences persist locally. */
export const usePlaybackStore = create<PlaybackState>()(
  persist(
    (set) => ({
      playing: false,
      speed: 1,
      resolution: "half",
      zoom: "fit",
      scope: "timeline",
      setPlaying: (playing) => set({ playing }),
      setSpeed: (speed) => set({ speed }),
      setResolution: (resolution) => set({ resolution }),
      setZoom: (zoom) => set({ zoom }),
      setScope: (scope) => set({ scope }),
    }),
    {
      name: "clipforge.preview",
      version: 1,
      // Only preferences persist; transport state always starts stopped.
      partialize: (s) => ({ resolution: s.resolution, zoom: s.zoom }),
    },
  ),
);
