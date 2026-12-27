/**
 * Typed IPC boundary. Components never call `invoke` directly: every backend
 * command gets one wrapper here so names and payload types live in one place.
 */
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { SystemInfo } from "@/types/system";

export { isTauri };

export function getSystemInfo(): Promise<SystemInfo> {
  return invoke<SystemInfo>("get_system_info");
}
