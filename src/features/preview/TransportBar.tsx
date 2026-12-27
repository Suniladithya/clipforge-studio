import { IconButton } from "@/components/ui";
import { jumpToEdge } from "@/features/timeline/actions";
import { formatTicksTimecode } from "@/timeline/time";
import { projectDuration } from "@/timeline/operations";
import { useProjectStore } from "@/store/projectStore";
import { useTimelineStore } from "@/store/timelineStore";

const PLAYBACK_PENDING = "Playback arrives with the preview engine in a later phase";

export function TransportBar() {
  const fps = useProjectStore((s) => s.project.settings.frameRate);
  const duration = useProjectStore((s) => projectDuration(s.project));
  const playhead = useTimelineStore((s) => s.playhead);
  const setPlayhead = useTimelineStore((s) => s.setPlayhead);
  const stepFrames = useTimelineStore((s) => s.stepFrames);

  return (
    <div className="flex h-11 shrink-0 items-center gap-3 border-t border-border bg-panel-raised px-3">
      <div className="w-48 font-mono text-xs whitespace-nowrap tabular-nums" aria-label="Playhead position / duration">
        <span className="text-accent">{formatTicksTimecode(playhead, fps)}</span>
        <span className="text-fg-subtle"> / {formatTicksTimecode(duration, fps)}</span>
      </div>

      <div className="mx-auto flex items-center gap-1">
        <IconButton icon="skipBack" label="Go to start (Home)" onClick={() => setPlayhead(0)} />
        <IconButton icon="stepBack" label="Previous frame (←)" onClick={() => stepFrames(-1)} />
        <IconButton icon="play" label="Play" title={PLAYBACK_PENDING} size="md" disabled />
        <IconButton icon="stepForward" label="Next frame (→)" onClick={() => stepFrames(1)} />
        <IconButton icon="skipForward" label="Next clip edge (↓)" onClick={() => jumpToEdge(1)} />
      </div>

      <div className="flex w-48 justify-end">
        <IconButton icon="maximize" label="Fullscreen preview" title={PLAYBACK_PENDING} disabled />
      </div>
    </div>
  );
}
