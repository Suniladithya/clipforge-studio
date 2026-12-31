import { memo } from "react";
import { IconButton, openContextMenu } from "@/components/ui";
import { cn } from "@/lib/cn";
import { updateTrackCommand } from "@/timeline/commands";
import type { Track } from "@/timeline/model";
import { useProjectStore } from "@/store/projectStore";
import { useSelectionStore } from "@/store/selectionStore";
import { TRACK_HEADER_WIDTH } from "./constants";
import { beginTrackResize } from "./interactions";
import { trackItems } from "./menus";

interface TrackHeaderProps {
  track: Track;
  selected: boolean;
  clipCount: number;
}

export const TrackHeader = memo(function TrackHeader({ track, selected, clipCount }: TrackHeaderProps) {
  const execute = useProjectStore((s) => s.execute);
  const select = useSelectionStore((s) => s.select);
  const isVideo = track.kind === "video";
  const compact = track.height < 44;

  return (
    <div
      onContextMenu={(e) => openContextMenu(e, trackItems(track))}
      className={cn(
        "sticky left-0 z-30 flex shrink-0 items-center gap-1 border-r border-b border-border pr-1.5 pl-0",
        selected ? "bg-surface" : "bg-panel-raised",
      )}
      style={{ width: TRACK_HEADER_WIDTH, height: track.height }}
    >
      <span
        className={cn("h-full w-1 shrink-0", track.subtitles ? "bg-track-text" : isVideo ? "bg-track-video" : "bg-track-audio")}
      />
      <button
        type="button"
        onClick={() => select({ kind: "track", id: track.id })}
        aria-pressed={selected}
        className="flex min-w-0 flex-1 flex-col justify-center self-stretch pl-1.5 text-left"
      >
        <span className="flex items-center gap-1 truncate text-xs font-medium text-fg">
          {track.subtitles && (
            <span title="Subtitle track" className="rounded-sm border border-fg-subtle/60 px-0.5 text-[8px] leading-tight text-fg-muted">
              CC
            </span>
          )}
          {track.name}
        </span>
        {!compact && (
          <span className="text-[10px] text-fg-subtle">
            {clipCount} {clipCount === 1 ? "clip" : "clips"}
          </span>
        )}
      </button>

      {isVideo && (
        <IconButton
          size="xs"
          icon={track.hidden ? "eyeOff" : "eye"}
          label={track.hidden ? `Show ${track.name}` : `Hide ${track.name}`}
          pressed={track.hidden}
          onClick={() => execute(updateTrackCommand(track.id, { hidden: !track.hidden }, "Toggle track visibility"))}
        />
      )}
      <IconButton
        size="xs"
        icon={track.muted ? "volumeOff" : "volume"}
        label={track.muted ? `Unmute ${track.name}` : `Mute ${track.name}`}
        pressed={track.muted}
        onClick={() => execute(updateTrackCommand(track.id, { muted: !track.muted }, "Toggle mute"))}
      />
      <IconButton
        size="xs"
        icon={track.locked ? "lock" : "unlock"}
        label={track.locked ? `Unlock ${track.name}` : `Lock ${track.name}`}
        pressed={track.locked}
        onClick={() =>
          execute(updateTrackCommand(track.id, { locked: !track.locked }, track.locked ? "Unlock track" : "Lock track"))
        }
      />

      {/* Drag to change the track height. */}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label={`Resize ${track.name}`}
        title="Drag to resize the track"
        onPointerDown={(e) => beginTrackResize(e, track)}
        className="absolute inset-x-0 -bottom-[3px] z-10 h-[6px] cursor-ns-resize hover:bg-accent/50"
      />
    </div>
  );
});
