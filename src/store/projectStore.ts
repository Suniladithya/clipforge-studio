import { create } from "zustand";
import type { AspectRatio, FrameRate } from "@/types/project";

/**
 * Project-level settings. Held in memory for now; persisting projects to
 * SQLite through the Rust backend is a later phase.
 */
interface ProjectState {
  name: string;
  aspectRatio: AspectRatio;
  frameRate: FrameRate;
  setName: (name: string) => void;
  setAspectRatio: (ratio: AspectRatio) => void;
  setFrameRate: (fps: FrameRate) => void;
}

export const useProjectStore = create<ProjectState>()((set) => ({
  name: "Untitled Project",
  aspectRatio: "16:9",
  frameRate: 30,
  setName: (name) => set({ name }),
  setAspectRatio: (aspectRatio) => set({ aspectRatio }),
  setFrameRate: (frameRate) => set({ frameRate }),
}));
