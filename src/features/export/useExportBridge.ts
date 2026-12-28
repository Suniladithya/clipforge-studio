import { useEffect } from "react";
import { isTauri } from "@/lib/tauri/commands";
import { initExportEvents } from "@/store/exportStore";

/** Subscribes the export store to the backend's progress and result events. */
export function useExportBridge(): void {
  useEffect(() => {
    if (!isTauri()) return;
    let off: (() => void) | null = null;
    let disposed = false;
    initExportEvents()
      .then((f) => (disposed ? f() : (off = f)))
      .catch((err: unknown) => console.error("[export] event subscription failed", err));
    return () => {
      disposed = true;
      off?.();
    };
  }, []);
}
