import { IconButton } from "@/components/ui";
import { cn } from "@/lib/cn";
import { useSelectionStore } from "@/store/selectionStore";
import { useTimelineStore } from "@/store/timelineStore";
import type { Track } from "@/types/project";
import { TRACK_HEADER_WIDTH, TRACK_HEIGHT } from "./constants";

interface TrackHeaderProps {
  track: Track;
  selected: boolean;
}

export function TrackHeader({ track, selected }: TrackHeaderProps) {
  const toggle = useTimelineStore((s) => s.toggleTrackFlag);
  const select = useSelectionStore((s) => s.select);
  const isVideo = track.kind === "video";

  return (
    <div
      className={cn(
        "sticky left-0 z-30 flex shrink-0 items-center gap-1 border-r border-b border-border pr-1.5 pl-0",
        selected ? "bg-surface" : "bg-panel-raised",
      )}
      style={{ width: TRACK_HEADER_WIDTH, height: TRACK_HEIGHT[track.kind] }}
    >
      <span className={cn("h-full w-1 shrink-0", isVideo ? "bg-track-video" : "bg-track-audio")} />
      <button
        type="button"
        onClick={() => select({ kind: "track", id: track.id })}
        aria-pressed={selected}
        className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch pl-1.5 text-left"
      >
        <span className="truncate text-xs font-medium text-fg">{track.name}</span>
      </button>

      {isVideo ? (
        <IconButton
          size="xs"
          icon={track.hidden ? "eyeOff" : "eye"}
          label={track.hidden ? `Show ${track.name}` : `Hide ${track.name}`}
          pressed={track.hidden}
          onClick={() => toggle(track.id, "hidden")}
        />
      ) : (
        <IconButton
          size="xs"
          icon={track.muted ? "volumeOff" : "volume"}
          label={track.muted ? `Unmute ${track.name}` : `Mute ${track.name}`}
          pressed={track.muted}
          onClick={() => toggle(track.id, "muted")}
        />
      )}
      <IconButton
        size="xs"
        icon={track.locked ? "lock" : "unlock"}
        label={track.locked ? `Unlock ${track.name}` : `Lock ${track.name}`}
        pressed={track.locked}
        onClick={() => toggle(track.id, "locked")}
      />
    </div>
  );
}
