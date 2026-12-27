/**
 * Typed IPC boundary. Components never call `invoke` directly: every backend
 * command gets one wrapper here so names and payload types live in one place.
 */
import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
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
