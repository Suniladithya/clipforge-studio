/** Mirrors `MediaAsset` etc. in src-tauri/src/models/media.rs. */
export type MediaKind = "video" | "audio" | "image";

export type MediaStatus = "processing" | "ready" | "error";

/** Playback proxy state (see src-tauri/src/services/proxy.rs). */
export type ProxyStatus = "pending" | "processing" | "ready" | "error";

export interface MediaAsset {
  id: number;
  projectId: number;
  filePath: string;
  fileName: string;
  kind: MediaKind;
  status: MediaStatus;
  error: string | null;
  fileSize: number;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  frameRate: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  audioChannels: number | null;
  sampleRate: number | null;
  thumbnailPath: string | null;
  importedAt: string;
  proxyStatus: ProxyStatus;
  /** Playback copy in the app cache (the editor never plays originals). */
  proxyPath: string | null;
  proxyError: string | null;
  /** Reversed playback copy, made on demand for reversed clips. */
  reverseStatus: "none" | "pending" | "processing" | "ready" | "error";
  reversePath: string | null;
  /** Seconds: time in the reversed copy = reverseSpan − time in the source. */
  reverseSpan: number | null;
  reverseError: string | null;
  /** The original file is no longer at `filePath`. */
  missing: boolean;
}

export interface RejectedFile {
  path: string;
  reason: string;
}

export interface ImportResult {
  queued: MediaAsset[];
  rejected: RejectedFile[];
}

/** Extensions the backend accepts (keep in sync with MediaKind::from_path). */
export const SUPPORTED_EXTENSIONS: Record<MediaKind, readonly string[]> = {
  video: ["mp4", "mov", "mkv", "avi", "webm"],
  audio: ["mp3", "wav", "aac"],
  image: ["png", "jpg", "jpeg", "webp"],
};
