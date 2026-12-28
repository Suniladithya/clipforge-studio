import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask } from "@tauri-apps/plugin-dialog";
import { isTauri } from "@/lib/tauri/commands";
import { useExportStore } from "@/store/exportStore";
import { useProjectStore } from "@/store/projectStore";

/**
 * Loads the saved project at startup and makes sure the last edit is saved
 * before the window closes (edits are otherwise saved 400 ms after they happen).
 * Closing during an export asks first; quitting cancels it (Rust cleans up).
 */
export function useProjectBridge(): void {
  useEffect(() => {
    void useProjectStore.getState().load();
    if (!isTauri()) return;

    let unlisten: (() => void) | undefined;
    let disposed = false;
    void getCurrentWindow()
      .onCloseRequested(async (event) => {
        if (useExportStore.getState().job) {
          const quit = await ask("An export is still running. Quit and cancel it?", {
            title: "ClipForge Studio",
            kind: "warning",
            okLabel: "Quit",
            cancelLabel: "Keep exporting",
          });
          if (!quit) {
            event.preventDefault();
            return;
          }
        }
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
