import { create } from "zustand";
import { persist } from "zustand/middleware";
import { clamp } from "@/lib/time";

/** Size limits (px) for the resizable regions. */
export const LAYOUT_LIMITS = {
  left: { min: 200, max: 380, initial: 270 },
  right: { min: 240, max: 400, initial: 300 },
  timeline: { min: 170, max: 560, initial: 290 },
} as const;

interface LayoutState {
  leftWidth: number;
  rightWidth: number;
  timelineHeight: number;
  /** Which panel the left region shows. */
  leftTab: "media" | "subtitles";
  setLeftTab: (tab: "media" | "subtitles") => void;
  setLeftWidth: (px: number) => void;
  setRightWidth: (px: number) => void;
  setTimelineHeight: (px: number) => void;
  resetLayout: () => void;
}

const initial = {
  leftWidth: LAYOUT_LIMITS.left.initial,
  rightWidth: LAYOUT_LIMITS.right.initial,
  timelineHeight: LAYOUT_LIMITS.timeline.initial,
};

export const useLayoutStore = create<LayoutState>()(
  persist(
    (set) => ({
      ...initial,
      leftTab: "media",
      setLeftTab: (leftTab) => set({ leftTab }),
      setLeftWidth: (px) => set({ leftWidth: clamp(px, LAYOUT_LIMITS.left.min, LAYOUT_LIMITS.left.max) }),
      setRightWidth: (px) =>
        set({ rightWidth: clamp(px, LAYOUT_LIMITS.right.min, LAYOUT_LIMITS.right.max) }),
      setTimelineHeight: (px) =>
        set({ timelineHeight: clamp(px, LAYOUT_LIMITS.timeline.min, LAYOUT_LIMITS.timeline.max) }),
      resetLayout: () => set(initial),
    }),
    {
      name: "clipforge.layout",
      version: 1,
      partialize: ({ leftWidth, rightWidth, timelineHeight }) => ({
        leftWidth,
        rightWidth,
        timelineHeight,
      }),
    },
  ),
);
