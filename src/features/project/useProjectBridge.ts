import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask } from "@tauri-apps/plugin-dialog";
import { isTauri } from "@/lib/tauri/commands";
import { useExportStore } from "@/store/exportStore";
import { useMediaStore } from "@/store/mediaStore";
import { useProjectPrefs, useProjectStore } from "@/store/projectStore";
import { useWaveformStore } from "@/store/waveformStore";
import { confirmLeave, reportMissingMedia } from "./projectActions";

/** How often the autosave timer looks for unsaved changes. */
const AUTOSAVE_CHECK_MS = 15_000;

/**
 * Project lifecycle glue:
 *  - loads the project that was open last time (offering recovery after a crash);
 *  - autosaves the project file every few minutes (when enabled and it has one);
 *  - marks the project changed when its export settings change;
 *  - reports missing media once per opened project;
 *  - before the window closes: asks during an export, and saves or asks
 *    about unsaved changes.
 */
export function useProjectBridge(): void {
  useEffect(() => {
    void useProjectStore.getState().load();
    if (!isTauri()) return;

    // Export settings are saved with the project.
    const offOptions = useExportStore.subscribe((s, prev) => {
      if (s.options !== prev.options) useProjectStore.getState().touch();
    });

    // Missing media: once the opened project's library has loaded.
    const offMedia = useMediaStore.subscribe((s, prev) => {
      if (s.loaded && (!prev.loaded || s.projectId !== prev.projectId)) {
        reportMissingMedia();
        // Free the previous project's waveforms.
        useWaveformStore.getState().retain(new Set(s.assets.map((a) => a.id)));
      }
    });

    let lastAutosave = Date.now();
    const timer = window.setInterval(() => {
      const prefs = useProjectPrefs.getState();
      const s = useProjectStore.getState();
      if (!prefs.autosave || !s.filePath || !s.dirty || s.busy || s.recovery) return;
      if (Date.now() - lastAutosave < prefs.autosaveMinutes * 60_000) return;
      lastAutosave = Date.now();
      void s.saveFile(false);
    }, AUTOSAVE_CHECK_MS);
    const offSaved = useProjectStore.subscribe((s, prev) => {
      if (s.lastFileSave !== prev.lastFileSave) lastAutosave = Date.now();
    });

    let unlisten: (() => void) | undefined;
    let disposed = false;
    let closing = false;
    void getCurrentWindow()
      .onCloseRequested(async (event) => {
        if (closing) {
          event.preventDefault();
          return;
        }
        closing = true;
        try {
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
          let leave = true;
          try {
            leave = await confirmLeave("closing");
          } catch {
            // Never trap the user in the app because saving failed: the working copy has the edits.
          }
          if (!leave) event.preventDefault();
        } finally {
          closing = false;
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });
    return () => {
      disposed = true;
      unlisten?.();
      offOptions();
      offMedia();
      offSaved();
      window.clearInterval(timer);
    };
  }, []);
}
