import { IconButton } from "@/components/ui";
import { formatTimecode } from "@/lib/time";
import { useProjectStore } from "@/store/projectStore";
import { useTimelineStore } from "@/store/timelineStore";

const PLAYBACK_PENDING = "Playback arrives once media can be added to the timeline";

export function TransportBar() {
  const fps = useProjectStore((s) => s.frameRate);
  const playhead = useTimelineStore((s) => s.playheadSeconds);
  // No clips exist yet, so the sequence duration is genuinely zero.
  const duration = 0;

  return (
    <div className="flex h-11 shrink-0 items-center gap-3 border-t border-border bg-panel-raised px-3">
      <div className="w-48 font-mono text-xs whitespace-nowrap tabular-nums">
        <span className="text-accent">{formatTimecode(playhead, fps)}</span>
        <span className="text-fg-subtle"> / {formatTimecode(duration, fps)}</span>
      </div>

      <div className="mx-auto flex items-center gap-1">
        <IconButton icon="skipBack" label="Go to start" title={PLAYBACK_PENDING} disabled />
        <IconButton icon="stepBack" label="Previous frame" title={PLAYBACK_PENDING} disabled />
        <IconButton icon="play" label="Play" title={PLAYBACK_PENDING} size="md" disabled />
        <IconButton icon="stepForward" label="Next frame" title={PLAYBACK_PENDING} disabled />
        <IconButton icon="skipForward" label="Go to end" title={PLAYBACK_PENDING} disabled />
      </div>

      <div className="flex w-48 justify-end">
        <IconButton icon="maximize" label="Fullscreen preview" title={PLAYBACK_PENDING} disabled />
      </div>
    </div>
  );
}
