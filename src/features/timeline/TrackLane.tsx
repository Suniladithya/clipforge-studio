import { cn } from "@/lib/cn";
import type { Track } from "@/types/project";
import { TRACK_HEIGHT } from "./constants";

interface TrackLaneProps {
  track: Track;
  width: number;
  gridPx: number;
  onClick: () => void;
}

/** The area where a track's clips will be placed. Empty until media import exists. */
export function TrackLane({ track, width, gridPx, onClick }: TrackLaneProps) {
  const dimmed = track.hidden || track.muted;
  return (
    <div
      onClick={onClick}
      className={cn("relative shrink-0 border-b border-border", dimmed && "opacity-50")}
      style={{
        width,
        height: TRACK_HEIGHT[track.kind],
        backgroundImage: [
          track.locked
            ? "repeating-linear-gradient(135deg, rgb(255 255 255 / 0.025) 0 6px, transparent 6px 12px)"
            : null,
          `repeating-linear-gradient(to right, rgb(255 255 255 / 0.035) 0 1px, transparent 1px ${gridPx}px)`,
        ]
          .filter(Boolean)
          .join(", "),
      }}
    />
  );
}
