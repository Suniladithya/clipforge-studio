import { memo } from "react";
import { openContextMenu } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { Clip, MediaAsset, Track } from "@/timeline/model";
import { ClipView } from "./ClipView";
import { beginLanePointer } from "./interactions";
import { laneMenu } from "./menus";

interface TrackLaneProps {
  track: Track;
  /** Clips on this track that overlap the visible window. */
  clips: readonly Clip[];
  ppt: number;
  width: number;
  gridPx: number;
  selected: ReadonlySet<string>;
  assets: ReadonlyMap<number, MediaAsset>;
}

export const TrackLane = memo(function TrackLane({ track, clips, ppt, width, gridPx, selected, assets }: TrackLaneProps) {
  const dimmed = track.hidden || track.muted;
  return (
    <div
      data-track-id={track.id}
      onPointerDown={beginLanePointer}
      onContextMenu={(e) => openContextMenu(e, laneMenu(track))}
      className="relative shrink-0 border-b border-border"
      style={{
        width,
        height: track.height,
        backgroundImage: [
          track.locked
            ? "repeating-linear-gradient(135deg, rgb(255 255 255 / 0.03) 0 6px, transparent 6px 12px)"
            : null,
          `repeating-linear-gradient(to right, rgb(255 255 255 / 0.035) 0 1px, transparent 1px ${gridPx}px)`,
        ]
          .filter(Boolean)
          .join(", "),
      }}
    >
      <div className={cn("absolute inset-0", dimmed && "opacity-45")}>
        {clips.map((clip) => (
          <ClipView
            key={clip.id}
            clip={clip}
            ppt={ppt}
            height={track.height}
            selected={selected.has(clip.id)}
            locked={track.locked}
            muted={track.muted}
            asset={"assetId" in clip ? assets.get(clip.assetId) : undefined}
          />
        ))}
      </div>
    </div>
  );
});
