import { useEffect } from "react";
import { create } from "zustand";
import { getSystemInfo, isTauri } from "@/lib/tauri/commands";
import { errorMessage, type SystemInfo } from "@/types/system";

export type SystemInfoState =
  | { status: "loading" }
  | { status: "browser" }
  | { status: "ready"; info: SystemInfo }
  | { status: "error"; message: string };

interface SystemStore {
  state: SystemInfoState;
  checking: boolean;
  /** Loads the info (`recheck`: search for FFmpeg again first). */
  load: (recheck?: boolean) => Promise<void>;
}

/** Backend/system info, shared by the status bar and the FFmpeg notice. */
export const useSystemStore = create<SystemStore>()((set, get) => ({
  state: isTauri() ? { status: "loading" } : { status: "browser" },
  checking: false,
  load: async (recheck = false) => {
    if (!isTauri() || get().checking) return;
    set({ checking: true });
    try {
      set({ state: { status: "ready", info: await getSystemInfo(recheck) } });
    } catch (e) {
      set({ state: { status: "error", message: errorMessage(e) } });
    } finally {
      set({ checking: false });
    }
  },
}));

/** True once the backend reported that FFmpeg or FFprobe can't be started. */
export function toolsMissing(state: SystemInfoState): boolean {
  return state.status === "ready" && (!state.info.ffmpeg.available || !state.info.ffprobe.available);
}

/** System info, loaded on first use. */
export function useSystemInfo(): SystemInfoState {
  const state = useSystemStore((s) => s.state);
  const loading = state.status === "loading";
  useEffect(() => {
    if (loading) void useSystemStore.getState().load();
  }, [loading]);
  return state;
}
