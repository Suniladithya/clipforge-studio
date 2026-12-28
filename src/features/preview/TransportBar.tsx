import { useEffect, useState } from "react";
import { IconButton, Select } from "@/components/ui";
import { jumpToEdge } from "@/features/timeline/actions";
import { formatTicksTimecode } from "@/timeline/time";
import { projectDuration } from "@/timeline/operations";
import { PLAYBACK_SPEEDS, usePlaybackStore, type PlaybackSpeed } from "@/store/playbackStore";
import { useProjectStore } from "@/store/projectStore";
import { useSelectedClipIds } from "@/store/selectionStore";
import { useTimelineStore } from "@/store/timelineStore";
import { exportCurrentFrame, togglePlayback } from "./playbackActions";

type ExportState = { kind: "idle" } | { kind: "busy" } | { kind: "done"; path: string } | { kind: "error"; message: string };

function errorMessage(e: unknown): string {
  if (e && typeof e === "object" && "message" in e) return String((e as { message: unknown }).message);
  return String(e);
}

const SPEED_OPTIONS = PLAYBACK_SPEEDS.map((v) => ({
  value: v,
  label: `${v}×`,
}));

interface TransportBarProps {
  onFullscreen: () => void;
  fullscreen: boolean;
}

export function TransportBar({ onFullscreen, fullscreen }: TransportBarProps) {
  const fps = useProjectStore((s) => s.project.settings.frameRate);
  const duration = useProjectStore((s) => projectDuration(s.project));
  const playhead = useTimelineStore((s) => s.playhead);
  const setPlayhead = useTimelineStore((s) => s.setPlayhead);
  const stepFrames = useTimelineStore((s) => s.stepFrames);
  const playing = usePlaybackStore((s) => s.playing);
  const speed = usePlaybackStore((s) => s.speed);
  const setSpeed = usePlaybackStore((s) => s.setSpeed);
  const soloing = usePlaybackStore((s) => s.scope === "selection");
  const hasSelection = useSelectedClipIds().length > 0;
  const playable = soloing ? hasSelection : duration > 0;
  const [exportState, setExportState] = useState<ExportState>({ kind: "idle" });
  useEffect(() => {
    if (exportState.kind !== "done" && exportState.kind !== "error") return;
    const id = setTimeout(() => setExportState({ kind: "idle" }), exportState.kind === "error" ? 8000 : 4000);
    return () => clearTimeout(id);
  }, [exportState]);
  const onExportFrame = () => {
    setExportState({ kind: "busy" });
    exportCurrentFrame().then(
      (path) => setExportState(path ? { kind: "done", path } : { kind: "idle" }),
      (e: unknown) => setExportState({ kind: "error", message: errorMessage(e) }),
    );
  };

  return (
    <div className="flex h-11 shrink-0 items-center gap-3 border-t border-border bg-panel-raised px-3">
      <div className="w-48 font-mono text-xs whitespace-nowrap tabular-nums" aria-label="Playhead position / duration">
        <span className="text-accent" data-testid="timecode">
          {formatTicksTimecode(playhead, fps)}
        </span>
        <span className="text-fg-subtle"> / {formatTicksTimecode(duration, fps)}</span>
      </div>

      <div className="mx-auto flex items-center gap-1">
        <IconButton icon="skipBack" label="Go to start (Home)" onClick={() => setPlayhead(0)} />
        <IconButton icon="stepBack" label="Previous frame (←)" onClick={() => stepFrames(-1)} />
        <IconButton
          icon={playing ? "pause" : "play"}
          label={playing ? "Pause (Space)" : soloing ? "Play selected clips (Space)" : "Play (Space)"}
          size="md"
          className="text-fg"
          disabled={!playing && !playable}
          onClick={togglePlayback}
        />
        <IconButton icon="stepForward" label="Next frame (→)" onClick={() => stepFrames(1)} />
        <IconButton icon="skipForward" label="Next clip edge (↓)" onClick={() => jumpToEdge(1)} />
      </div>

      <div className="flex w-48 items-center justify-end gap-1.5">
        {exportState.kind !== "idle" && (
          <span
            role="status"
            data-testid="export-frame-status"
            title={exportState.kind === "done" ? exportState.path : exportState.kind === "error" ? exportState.message : undefined}
            className={`max-w-24 truncate text-2xs ${exportState.kind === "error" ? "text-rose-400" : "text-fg-muted"}`}
          >
            {exportState.kind === "busy" ? "Rendering…" : exportState.kind === "done" ? "Frame saved" : "Export failed"}
          </span>
        )}
        <IconButton
          icon="camera"
          label="Export frame as PNG (final render)"
          disabled={exportState.kind === "busy" || duration === 0}
          onClick={onExportFrame}
        />
        <div className="w-[4.5rem]">
          <Select<PlaybackSpeed>
            aria-label="Playback speed"
            title="Playback speed"
            value={speed}
            options={SPEED_OPTIONS}
            onValueChange={setSpeed}
            className="h-7 text-xs"
          />
        </div>
        <IconButton
          icon="maximize"
          label={fullscreen ? "Exit fullscreen (Esc)" : "Fullscreen preview"}
          pressed={fullscreen}
          onClick={onFullscreen}
        />
      </div>
    </div>
  );
}
