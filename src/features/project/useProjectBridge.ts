import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "@/lib/tauri/commands";
import { useProjectStore } from "@/store/projectStore";

/**
 * Loads the saved project at startup and makes sure the last edit is saved
 * before the window closes (edits are otherwise saved 400 ms after they happen).
 */
export function useProjectBridge(): void {
  useEffect(() => {
    void useProjectStore.getState().load();
    if (!isTauri()) return;

    let unlisten: (() => void) | undefined;
    let disposed = false;
    void getCurrentWindow()
      .onCloseRequested(async () => {
        try {
          await useProjectStore.getState().flush();
        } catch {
          // Never block closing the app on a failed save.
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
}
