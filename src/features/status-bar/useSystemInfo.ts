import { useEffect, useState } from "react";
import { getSystemInfo, isTauri } from "@/lib/tauri/commands";
import type { SystemInfo } from "@/types/system";

export type SystemInfoState =
  | { status: "loading" }
  | { status: "browser" }
  | { status: "ready"; info: SystemInfo }
  | { status: "error"; message: string };

/** Loads backend/system info once on startup. */
export function useSystemInfo(): SystemInfoState {
  const [state, setState] = useState<SystemInfoState>(() =>
    isTauri() ? { status: "loading" } : { status: "browser" },
  );

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    getSystemInfo()
      .then((info) => {
        if (!cancelled) setState({ status: "ready", info });
      })
      .catch((err: unknown) => {
        const message =
          typeof err === "object" && err !== null && "message" in err
            ? String((err as { message: unknown }).message)
            : String(err);
        if (!cancelled) setState({ status: "error", message });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return state;
}
