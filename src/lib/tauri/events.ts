/** Typed subscriptions to backend and window events. Each returns an unsubscribe function. */
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { MediaAsset } from "@/types/media";

/** Must match ASSET_UPDATED_EVENT in src-tauri/src/lib.rs. */
const ASSET_UPDATED = "media://asset-updated";

export function onAssetUpdated(handler: (asset: MediaAsset) => void): Promise<UnlistenFn> {
  return listen<MediaAsset>(ASSET_UPDATED, (event) => handler(event.payload));
}

/** Must match PROXY_PROGRESS_EVENT in src-tauri/src/lib.rs. */
const PROXY_PROGRESS = "media://proxy-progress";

export function onProxyProgress(handler: (id: number, progress: number) => void): Promise<UnlistenFn> {
  return listen<{ id: number; progress: number }>(PROXY_PROGRESS, (e) => handler(e.payload.id, e.payload.progress));
}

/** Must match ExportProgress in src-tauri/src/services/export/mod.rs. */
export interface ExportProgressEvent {
  jobId: number;
  phase: "rendering" | "finalizing";
  progress: number;
  frame: number;
  totalFrames: number;
  /** Frames rendered per second. */
  speed: number;
  elapsedSeconds: number;
  etaSeconds: number | null;
}

/** Must match ExportFinished in src-tauri/src/services/export/mod.rs. */
export interface ExportFinishedEvent {
  jobId: number;
  status: "done" | "cancelled" | "failed";
  path: string | null;
  error: string | null;
  elapsedSeconds: number;
  fileSize: number | null;
}

/** Must match EXPORT_PROGRESS_EVENT / EXPORT_FINISHED_EVENT in src-tauri/src/lib.rs. */
export function onExportProgress(handler: (e: ExportProgressEvent) => void): Promise<UnlistenFn> {
  return listen<ExportProgressEvent>("export://progress", (e) => handler(e.payload));
}

export function onExportFinished(handler: (e: ExportFinishedEvent) => void): Promise<UnlistenFn> {
  return listen<ExportFinishedEvent>("export://finished", (e) => handler(e.payload));
}

export type FileDragEvent =
  { type: "enter"; paths: string[] } | { type: "over" } | { type: "drop"; paths: string[] } | { type: "leave" };

/** Files dragged from Explorer onto the window. The OS supplies real file paths. */
export function onFileDrag(handler: (event: FileDragEvent) => void): Promise<UnlistenFn> {
  return getCurrentWebview().onDragDropEvent((event) => {
    const p = event.payload;
    switch (p.type) {
      case "enter":
        handler({ type: "enter", paths: p.paths });
        break;
      case "over":
        handler({ type: "over" });
        break;
      case "drop":
        handler({ type: "drop", paths: p.paths });
        break;
      case "leave":
        handler({ type: "leave" });
        break;
    }
  });
}
