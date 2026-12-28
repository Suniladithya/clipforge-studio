/**
 * Typed IPC boundary. Components never call `invoke` directly: every backend
 * command gets one wrapper here so names and payload types live in one place.
 */
import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { ExportPlan } from "@/render/export";
import type { ImportResult, MediaAsset } from "@/types/media";
import { SUPPORTED_EXTENSIONS } from "@/types/media";
import type { SystemInfo } from "@/types/system";

export { isTauri };

export function getSystemInfo(): Promise<SystemInfo> {
  return invoke<SystemInfo>("get_system_info");
}

// ---- Media ----------------------------------------------------------------

export function importMedia(paths: string[]): Promise<ImportResult> {
  return invoke<ImportResult>("import_media", { paths });
}

export function listMedia(): Promise<MediaAsset[]> {
  return invoke<MediaAsset[]>("list_media");
}

/** Removes assets from the project. Original files are kept. */
export function removeMedia(ids: number[]): Promise<void> {
  return invoke<void>("remove_media", { ids });
}

export function retryMedia(id: number): Promise<MediaAsset> {
  return invoke<MediaAsset>("retry_media", { id });
}

/** Re-queues the playback proxy of an asset whose proxy failed. */
export function retryProxy(id: number): Promise<MediaAsset> {
  return invoke<MediaAsset>("retry_proxy", { id });
}

/** URL for a playback proxy (served from the app's proxies cache folder only). */
export function proxyUrl(path: string): string {
  return convertFileSrc(path);
}

// ---- Project ----------------------------------------------------------------

export interface ProjectRecord {
  id: number;
  name: string;
  /** Timeline document JSON; null until the first save. */
  document: string | null;
  updatedAt: string | null;
}

export function loadProject(): Promise<ProjectRecord> {
  return invoke<ProjectRecord>("load_project");
}

export function saveProject(document: string): Promise<void> {
  return invoke<void>("save_project", { document });
}

/** Opens the native file picker. Resolves to [] if the user cancels. */
export async function pickMediaFiles(): Promise<string[]> {
  const all = Object.values(SUPPORTED_EXTENSIONS).flat();
  const result = await open({
    title: "Import media",
    multiple: true,
    directory: false,
    filters: [
      { name: "All supported media", extensions: all },
      { name: "Video", extensions: [...SUPPORTED_EXTENSIONS.video] },
      { name: "Audio", extensions: [...SUPPORTED_EXTENSIONS.audio] },
      { name: "Images", extensions: [...SUPPORTED_EXTENSIONS.image] },
    ],
  });
  return result ?? [];
}

/** URL for a thumbnail inside the app's thumbnails folder (asset protocol). */
export function thumbnailUrl(path: string): string {
  return convertFileSrc(path);
}

// ---- Rendering and export --------------------------------------------------

/** Renders frame `frame` of the plan from the original media (FFmpeg) and returns PNG bytes. */
export function renderFrame(plan: ExportPlan, frame: number): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>("render_frame", { plan, frame });
}

/** Asks where to save, then renders the frame there. Resolves to the path, or null if cancelled. */
export function exportFrame(plan: ExportPlan, frame: number, suggestedName: string): Promise<string | null> {
  return invoke<string | null>("export_frame", { plan, frame, suggestedName });
}

/** Output settings; resolution and frame rate travel in the plan. Must match ExportSettings in Rust. */
export interface ExportSettings {
  /** kbit/s */
  videoBitrate: number;
  /** kbit/s */
  audioBitrate: number;
  sampleRate: 44100 | 48000;
  channels: 1 | 2;
  encoder: "x264" | "qsv";
  speed: "fast" | "balanced" | "quality";
}

export interface ExportDestination {
  token: number;
  path: string;
  fileName: string;
}

/** Native save dialog for the MP4. The UI gets a token, never write access to a path. */
export function chooseExportDestination(suggestedName: string): Promise<ExportDestination | null> {
  return invoke<ExportDestination | null>("choose_export_destination", { suggestedName });
}

/** Starts the background export; resolves to the job id. Progress arrives as events. */
export function startExport(token: number, plan: ExportPlan, settings: ExportSettings): Promise<number> {
  return invoke<number>("start_export", { token, plan, settings });
}

export function cancelExport(jobId: number): Promise<boolean> {
  return invoke<boolean>("cancel_export", { jobId });
}

/** Opens Explorer with the exported file selected. */
export function revealExport(jobId: number): Promise<void> {
  return invoke<void>("reveal_export", { jobId });
}

export function exportCapabilities(): Promise<{ qsv: boolean }> {
  return invoke<{ qsv: boolean }>("export_capabilities");
}
