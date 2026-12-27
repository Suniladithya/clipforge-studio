/** Mirrors `SystemInfo` in src-tauri/src/commands/system.rs. */
export interface ToolStatus {
  available: boolean;
  version: string | null;
}

export interface SystemInfo {
  appVersion: string;
  os: string;
  arch: string;
  ffmpeg: ToolStatus;
  ffprobe: ToolStatus;
}

/** Mirrors `AppError` in src-tauri/src/error.rs. */
export interface AppError {
  kind: "internal";
  message: string;
}
