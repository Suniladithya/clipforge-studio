import { createPortal } from "react-dom";
import { Icon } from "@/components/ui";
import { cn } from "@/lib/cn";
import { pxPerTick, useTimelineStore } from "@/store/timelineStore";
import { RULER_HEIGHT, TRACK_HEADER_WIDTH } from "./constants";
import { useAssetDragStore } from "./interactions";

/**
 * Playhead line and handle. Its own component so playhead moves re-render
 * only this, not the lanes.
 */
export function Playhead() {
  const playhead = useTimelineStore((s) => s.playhead);
  const pps = useTimelineStore((s) => s.pxPerSecond);
  const left = TRACK_HEADER_WIDTH + playhead * pxPerTick(pps);
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute top-0 bottom-0 z-[35] w-px -translate-x-1/2 bg-playhead"
      style={{ left }}
    >
      <div
        className="absolute -translate-x-1/2 border-x-[6px] border-t-[8px] border-x-transparent border-t-playhead"
        style={{ top: RULER_HEIGHT - 8, left: 0.5 }}
      />
    </div>
  );
}

/** Yellow guide where a dragged edge snapped. */
export function SnapGuide() {
  const at = useTimelineStore((s) => s.draft?.snapAt ?? null);
  const pps = useTimelineStore((s) => s.pxPerSecond);
  if (at === null) return null;
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute bottom-0 z-[36] w-px bg-snap"
      style={{ top: RULER_HEIGHT, left: TRACK_HEADER_WIDTH + at * pxPerTick(pps) }}
    />
  );
}

export function MarqueeBox() {
  const m = useTimelineStore((s) => s.marquee);
  if (!m) return null;
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute z-[36] border border-accent bg-accent/10"
      style={{
        left: TRACK_HEADER_WIDTH + m.x0,
        top: RULER_HEIGHT + m.y0,
        width: m.x1 - m.x0,
        height: m.y1 - m.y0,
      }}
    />
  );
}

/** The chip that follows the pointer while dragging media from the library. */
export function AssetDragGhost() {
  const { asset, x, y, target } = useAssetDragStore();
  if (!asset) return null;
  return createPortal(
    <div
      aria-hidden
      className={cn(
        "pointer-events-none fixed z-[1000] flex max-w-64 items-center gap-1.5 rounded-md border px-2 py-1 text-xs shadow-lg",
        target ? "border-accent bg-panel-raised text-fg" : "border-border bg-panel-raised/90 text-fg-subtle",
      )}
      style={{ left: x + 14, top: y + 10 }}
    >
      <Icon name={asset.kind === "audio" ? "music" : asset.kind === "image" ? "image" : "film"} size={12} />
      <span className="truncate">{asset.fileName}</span>
      <span className={target ? "text-accent" : "text-rose-300"}>{target ? `→ ${target}` : "Drop on a track"}</span>
    </div>,
    document.body,
  );
}
