import { useEffect } from "react";
import { isTauri } from "@/lib/tauri/commands";
import { onAssetUpdated, onFileDrag, onProxyProgress } from "@/lib/tauri/events";
import { useMediaStore } from "@/store/mediaStore";

/**
 * Connects the media store to the backend: loads the library once, applies
 * background progress events, and turns OS file drops into imports.
 */
export function useMediaBridge(): void {
  useEffect(() => {
    if (!isTauri()) return;
    const store = useMediaStore.getState();
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const keep = (p: Promise<() => void>) =>
      p.then((un) => (disposed ? un() : unlisteners.push(un))).catch((err: unknown) => {
        console.error("[media] event subscription failed", err);
      });

    // Subscribe before loading so no update is missed in between.
    keep(onAssetUpdated((asset) => useMediaStore.getState().applyUpdate(asset)));
    keep(onProxyProgress((id, progress) => useMediaStore.getState().setProxyProgress(id, progress)));
    keep(
      onFileDrag((event) => {
        const s = useMediaStore.getState();
        if (event.type === "enter" || event.type === "over") s.setDragActive(true);
        else if (event.type === "leave") s.setDragActive(false);
        else {
          s.setDragActive(false);
          void s.importPaths(event.paths);
        }
      }),
    );
    void store.load();

    return () => {
      disposed = true;
      unlisteners.forEach((un) => un());
    };
  }, []);
}
