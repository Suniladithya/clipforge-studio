import { create } from "zustand";
import { clamp } from "@/lib/time";
import type { TimelineCommand } from "@/timeline/history";
import type { Project } from "@/timeline/model";
import { snapToFrame, ticksPerFrame, TICKS_PER_SECOND } from "@/timeline/time";
import { useProjectStore } from "./projectStore";

export const ZOOM_LIMITS = { min: 4, max: 240, initial: 40 } as const; // pixels per second

/**
 * An edit in progress (drag, trim, drop). The timeline renders `project`,
 * which is `command` applied to the real project, so what you see while
 * dragging is exactly what releasing will commit.
 */
export interface Draft {
  command: TimelineCommand;
  project: Project;
  /** Tick position of the active snap guide, if snapped. */
  snapAt: number | null;
}

/** Marquee rectangle in timeline-content pixels (x from the lanes' left edge). */
export interface Marquee {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** View state of the timeline: not part of the project document, not undoable. */
interface TimelineViewState {
  pxPerSecond: number;
  /** Playhead position in ticks, always on a frame boundary. */
  playhead: number;
  snapping: boolean;
  draft: Draft | null;
  marquee: Marquee | null;
  setZoom: (pxPerSecond: number) => void;
  setPlayhead: (ticks: number) => void;
  stepFrames: (frames: number) => void;
  toggleSnapping: () => void;
  /** Previews a command; pass null to cancel. */
  setDraft: (command: TimelineCommand | null, snapAt?: number | null) => void;
  /** Commits the current draft as an undoable edit. */
  commitDraft: () => boolean;
  setMarquee: (m: Marquee | null) => void;
}

export const useTimelineStore = create<TimelineViewState>()((set, get) => ({
  pxPerSecond: ZOOM_LIMITS.initial,
  playhead: 0,
  snapping: true,
  draft: null,
  marquee: null,

  setZoom: (px) => set({ pxPerSecond: clamp(px, ZOOM_LIMITS.min, ZOOM_LIMITS.max) }),

  setPlayhead: (ticks) => {
    const fps = useProjectStore.getState().project.settings.frameRate;
    set({ playhead: Math.max(0, snapToFrame(ticks, fps)) });
  },

  stepFrames: (frames) => {
    const fps = useProjectStore.getState().project.settings.frameRate;
    const { playhead } = get();
    set({ playhead: Math.max(0, snapToFrame(playhead, fps) + frames * ticksPerFrame(fps)) });
  },

  toggleSnapping: () => set((s) => ({ snapping: !s.snapping })),

  setDraft: (command, snapAt = null) => {
    if (!command) {
      if (get().draft) set({ draft: null });
      return;
    }
    const project = command.execute(useProjectStore.getState().project);
    set({ draft: { command, project, snapAt } });
  },

  commitDraft: () => {
    const draft = get().draft;
    set({ draft: null });
    return draft ? useProjectStore.getState().execute(draft.command) : false;
  },

  setMarquee: (marquee) => set({ marquee }),
}));

export const pxPerTick = (pxPerSecond: number) => pxPerSecond / TICKS_PER_SECOND;

/** The project to draw: the draft while an edit is being dragged, else the real one. */
export function useDisplayProject(): Project {
  const draft = useTimelineStore((s) => s.draft?.project ?? null);
  const project = useProjectStore((s) => s.project);
  return draft ?? project;
}
