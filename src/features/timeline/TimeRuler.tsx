import { memo, useMemo } from "react";
import { formatRulerLabel } from "@/lib/time";
import { pxPerTick, useTimelineStore } from "@/store/timelineStore";
import { RULER_HEIGHT, majorIntervalFor } from "./constants";
import { clientToContent } from "./geometry";
import { startPointerDrag } from "./pointerDrag";

interface TimeRulerProps {
  pxPerSecond: number;
  width: number;
  /** Visible window in seconds; only labels inside it are rendered. */
  fromSeconds: number;
  toSeconds: number;
}

/**
 * Time ruler. Minor ticks are a CSS gradient (no DOM nodes) and only the
 * labelled ticks in the visible window are elements. Click or drag to seek.
 */
export const TimeRuler = memo(function TimeRuler({ pxPerSecond, width, fromSeconds, toSeconds }: TimeRulerProps) {
  const major = majorIntervalFor(pxPerSecond);
  const majorPx = major * pxPerSecond;

  const labels = useMemo(() => {
    const out: number[] = [];
    for (let t = Math.max(0, Math.floor(fromSeconds / major) * major); t <= toSeconds; t += major) out.push(t);
    return out;
  }, [fromSeconds, toSeconds, major]);

  const seek = (clientX: number, clientY: number) => {
    const pos = clientToContent(clientX, clientY);
    const { setPlayhead, pxPerSecond: pps } = useTimelineStore.getState();
    if (pos) setPlayhead(Math.max(0, pos.x) / pxPerTick(pps));
  };

  return (
    <div
      aria-label="Time ruler: click or drag to move the playhead"
      className="relative shrink-0 cursor-pointer border-b border-border bg-panel-raised"
      style={{
        width,
        height: RULER_HEIGHT,
        backgroundImage: `repeating-linear-gradient(to right, var(--color-border-strong) 0 1px, transparent 1px ${majorPx / 5}px)`,
        backgroundSize: `100% 6px`,
        backgroundPosition: "bottom left",
        backgroundRepeat: "no-repeat",
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        seek(e.clientX, e.clientY);
        startPointerDrag(e, { onMove: (p) => seek(p.clientX, p.clientY), onEnd: () => {} }, { threshold: 0 });
      }}
    >
      {labels.map((t) => (
        <div key={t} className="absolute top-0 bottom-0 border-l border-fg-subtle/60" style={{ left: t * pxPerSecond }}>
          <span className="absolute top-1 left-1 font-mono text-[10px] text-fg-subtle">{formatRulerLabel(t)}</span>
        </div>
      ))}
    </div>
  );
});
