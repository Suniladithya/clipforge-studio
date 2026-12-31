import { memo } from "react";
import { cn } from "@/lib/cn";
import type { ToolStatus } from "@/types/system";
import { toolsMissing, useSystemInfo, useSystemStore } from "./useSystemInfo";

function StatusDot({ tone }: { tone: "ok" | "warn" | "idle" }) {
  return (
    <span
      className={cn(
        "inline-block h-1.5 w-1.5 rounded-full",
        tone === "ok" && "bg-track-audio",
        tone === "warn" && "bg-amber-400",
        tone === "idle" && "bg-fg-subtle",
      )}
    />
  );
}

function ToolIndicator({ name, tool }: { name: string; tool: ToolStatus }) {
  // "ffmpeg version 7.1-full_build ..." -> "7.1-full_build"
  const version = tool.version?.split(" ")[2];
  return (
    <span
      className="flex items-center gap-1.5"
      title={tool.available ? `${tool.version ?? name}\n${tool.path ?? ""}` : `${name} was not found or could not be started`}
    >
      <StatusDot tone={tool.available ? "ok" : "warn"} />
      {name}
      <span className="text-fg-subtle">{tool.available ? (version ?? "found") : "not found"}</span>
    </span>
  );
}

export const StatusBar = memo(function StatusBar() {
  const state = useSystemInfo();

  return (
    <footer className="flex h-6 shrink-0 items-center gap-4 border-t border-border bg-panel-raised px-3 text-2xs text-fg-muted">
      {state.status === "loading" && (
        <span className="flex items-center gap-1.5">
          <StatusDot tone="idle" /> Checking FFmpeg…
        </span>
      )}
      {state.status === "browser" && (
        <span className="flex items-center gap-1.5">
          <StatusDot tone="warn" /> Browser preview: Rust backend not available
        </span>
      )}
      {state.status === "error" && (
        <span className="flex items-center gap-1.5 text-amber-300">
          <StatusDot tone="warn" /> Backend error: {state.message}
        </span>
      )}
      {state.status === "ready" && (
        <>
          <ToolIndicator name="FFmpeg" tool={state.info.ffmpeg} />
          <ToolIndicator name="FFprobe" tool={state.info.ffprobe} />
          {toolsMissing(state) && <CheckAgain />}
          <span className="ml-auto text-fg-subtle">
            v{state.info.appVersion} · {state.info.os}/{state.info.arch}
          </span>
        </>
      )}
    </footer>
  );
});

function CheckAgain() {
  const checking = useSystemStore((s) => s.checking);
  return (
    <button
      type="button"
      disabled={checking}
      onClick={() => void useSystemStore.getState().load(true)}
      className="rounded border border-border px-1.5 text-fg hover:bg-surface disabled:opacity-50"
    >
      {checking ? "Checking…" : "Check again"}
    </button>
  );
}
