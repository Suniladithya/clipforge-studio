import { memo, useState } from "react";
import { Button, Icon } from "@/components/ui";
import { toolsMissing, useSystemInfo, useSystemStore } from "@/features/status-bar/useSystemInfo";

const INSTALL_COMMAND = "winget install Gyan.FFmpeg";

/**
 * Shown while FFmpeg or FFprobe can't be found: importing, previewing and
 * exporting need them. Explains how to install and checks again.
 */
export const FfmpegNotice = memo(function FfmpegNotice() {
  const state = useSystemInfo();
  const checking = useSystemStore((s) => s.checking);
  const [hidden, setHidden] = useState(false);
  const [copied, setCopied] = useState(false);
  if (hidden || !toolsMissing(state) || state.status !== "ready") return null;
  const missing = [!state.info.ffmpeg.available && "FFmpeg", !state.info.ffprobe.available && "FFprobe"]
    .filter(Boolean)
    .join(" and ");
  return (
    <div
      role="alert"
      className="flex shrink-0 items-start gap-3 border-b border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-fg-muted"
    >
      <Icon name="alert" size={16} className="mt-0.5 shrink-0 text-amber-400" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="font-medium text-fg">
          {missing} not found: importing, preview proxies and export won't work yet.
        </p>
        <p>
          Install FFmpeg (free) by running{" "}
          <code className="rounded bg-surface px-1 py-0.5 font-mono text-[11px] text-fg">{INSTALL_COMMAND}</code> in a
          terminal, or unzip an FFmpeg build into <code className="font-mono">C:\ffmpeg</code> (so that{" "}
          <code className="font-mono">C:\ffmpeg\bin\ffmpeg.exe</code> exists). Then press Check again.
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            void navigator.clipboard?.writeText(INSTALL_COMMAND).then(() => setCopied(true));
          }}
        >
          {copied ? "Copied" : "Copy command"}
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={checking}
          onClick={() => void useSystemStore.getState().load(true)}
        >
          {checking ? "Checking…" : "Check again"}
        </Button>
        <button
          type="button"
          aria-label="Hide this message"
          onClick={() => setHidden(true)}
          className="text-fg-subtle hover:text-fg"
        >
          <Icon name="x" size={14} />
        </button>
      </div>
    </div>
  );
});
