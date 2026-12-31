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

/** `recheck` searches for FFmpeg/FFprobe again (after the user installed them). */
export function getSystemInfo(recheck = false): Promise<SystemInfo> {
  return invoke<SystemInfo>("get_system_info", { recheck });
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

/** A project as the backend opened it (see src-tauri/src/commands/project.rs). */
export interface OpenedProject {
  id: number;
  name: string;
  /** The .cfproj file; null for an untitled project. */
  filePath: string | null;
  /** Payload JSON `{project, exportSettings}` (or a bare project from older versions); null = empty. */
  document: string | null;
  /** Has edits that are not in the project file. */
  dirty: boolean;
  /** Asset ids in the document → ids in this machine's library (when read from a file). */
  assetMap: { from: number; to: number }[];
  /** Unsaved edits left by an interrupted session. */
  recovery: { autosavedAt: string | null; fileSavedAt: string | null } | null;
  fromBackup: boolean;
  notice: string | null;
}

export interface SavedProject {
  filePath: string;
  fileName: string;
  savedAt: string;
}

export interface RecentProject {
  id: number;
  name: string;
  filePath: string;
  openedAt: string | null;
  exists: boolean;
}

export interface ProjectTemplate {
  id: number;
  name: string;
  document: string;
  createdAt: string;
}

export function loadProject(): Promise<OpenedProject> {
  return invoke<OpenedProject>("load_project");
}

/** Autosaves the working copy (crash recovery). */
export function saveProject(document: string): Promise<void> {
  return invoke<void>("save_project", { document });
}

export function newProject(document: string | null): Promise<OpenedProject> {
  return invoke<OpenedProject>("new_project", { document });
}

/** Shows the Open dialog; null if cancelled. */
export function openProjectDialog(): Promise<OpenedProject | null> {
  return invoke<OpenedProject | null>("open_project_dialog");
}

export function openRecentProject(id: number): Promise<OpenedProject> {
  return invoke<OpenedProject>("open_recent_project", { id });
}

/** Writes the project file (asking where for Save As or an untitled project); null if cancelled. */
export function saveProjectFile(document: string, saveAs: boolean): Promise<SavedProject | null> {
  return invoke<SavedProject | null>("save_project_file", { document, saveAs });
}

/** Drops unsaved edits and reopens the project as last saved. */
export function discardProjectChanges(): Promise<OpenedProject> {
  return invoke<OpenedProject>("discard_project_changes");
}

export function recentProjects(): Promise<RecentProject[]> {
  return invoke<RecentProject[]>("recent_projects");
}

export function removeRecentProject(id: number): Promise<void> {
  return invoke<void>("remove_recent_project", { id });
}

export function listTemplates(): Promise<ProjectTemplate[]> {
  return invoke<ProjectTemplate[]>("list_templates");
}

export function saveTemplate(name: string, document: string): Promise<number> {
  return invoke<number>("save_template", { name, document });
}

export function deleteTemplate(id: number): Promise<void> {
  return invoke<void>("delete_template", { id });
}

// ---- Subtitles -----------------------------------------------------------------

/** Shows an Open dialog for an .srt file; null if cancelled. */
export function readSubtitlesDialog(): Promise<{ fileName: string; text: string } | null> {
  return invoke<{ fileName: string; text: string } | null>("read_subtitles_dialog");
}

/** Shows a Save dialog and writes the SRT text; resolves to the file name, or null if cancelled. */
export function writeSubtitlesDialog(text: string, suggestedName: string): Promise<string | null> {
  return invoke<string | null>("write_subtitles_dialog", { text, suggestedName });
}

/** Writes `<video>.srt` next to a finished export. */
export function writeExportSubtitles(jobId: number, text: string): Promise<string> {
  return invoke<string>("write_export_subtitles", { jobId, text });
}

// ---- Missing media, waveforms, reverse ---------------------------------------------

/** Asks for the new location of a missing file; null if cancelled. */
export function relinkMedia(id: number): Promise<MediaAsset | null> {
  return invoke<MediaAsset | null>("relink_media", { id });
}

/** Asks for a folder and relinks missing files found in it by name; null if cancelled. */
export function relinkFolder(): Promise<{ relinked: MediaAsset[]; notFound: number[] } | null> {
  return invoke<{ relinked: MediaAsset[]; notFound: number[] } | null>("relink_folder");
}

/** Audio peaks: one byte (0..255) per 10 ms. */
export async function mediaWaveform(id: number): Promise<Uint8Array> {
  const buf = await invoke<ArrayBuffer>("media_waveform", { id });
  return new Uint8Array(buf);
}

/** Starts making the reversed preview copy of an asset. */
export function requestReverse(id: number): Promise<MediaAsset> {
  return invoke<MediaAsset>("request_reverse", { id });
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
