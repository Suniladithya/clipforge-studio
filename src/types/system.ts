/** Mirrors `SystemInfo` in src-tauri/src/commands/system.rs. */
export interface ToolStatus {
  available: boolean;
  version: string | null;
  /** Where it was found (see src-tauri/src/services/tools.rs). */
  source: "bundled" | "portable" | "path" | "installed" | "notFound";
  path: string | null;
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
  kind: "internal" | "database" | "io" | "invalidInput" | "notFound";
  message: string;
}

/** Readable message from anything a command can reject with. */
export function errorMessage(err: unknown): string {
  if (typeof err === "string") return err;
  if (typeof err === "object" && err !== null && "message" in err) {
    return String((err as { message: unknown }).message);
  }
  return String(err);
}
