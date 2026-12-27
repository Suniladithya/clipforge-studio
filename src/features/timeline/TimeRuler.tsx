import { useMemo, useRef, type PointerEvent } from "react";
import { formatRulerLabel } from "@/lib/time";
import { RULER_HEIGHT, majorIntervalFor } from "./constants";

interface TimeRulerProps {
  pxPerSecond: number;
  durationSeconds: number;
  playheadSeconds: number;
  onSeek: (seconds: number) => void;
}

/**
 * Time ruler. Minor ticks are a CSS gradient (no DOM nodes); only labelled
 * major ticks are elements, so the element count stays small at any zoom.
 */
export function TimeRuler({ pxPerSecond, durationSeconds, playheadSeconds, onSeek }: TimeRulerProps) {
  const ref = useRef<HTMLDivElement>(null);
  const width = durationSeconds * pxPerSecond;
  const major = majorIntervalFor(pxPerSecond);
  const majorPx = major * pxPerSecond;

  const labels = useMemo(() => {
    const out: number[] = [];
    for (let t = 0; t <= durationSeconds; t += major) out.push(t);
    return out;
  }, [durationSeconds, major]);

  const seekFromPointer = (e: PointerEvent<HTMLDivElement>) => {
    const rect = ref.current?.getBoundingClientRect();
    if (rect) onSeek((e.clientX - rect.left) / pxPerSecond);
  };

  return (
    <div
      ref={ref}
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
        e.currentTarget.setPointerCapture(e.pointerId);
        seekFromPointer(e);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) seekFromPointer(e);
      }}
    >
      {labels.map((t) => (
        <div key={t} className="absolute top-0 bottom-0 border-l border-fg-subtle/60" style={{ left: t * pxPerSecond }}>
          <span className="absolute top-1 left-1 font-mono text-[10px] text-fg-subtle">{formatRulerLabel(t)}</span>
        </div>
      ))}

      {/* Playhead handle */}
      <div
        className="pointer-events-none absolute bottom-0 -translate-x-1/2"
        style={{ left: playheadSeconds * pxPerSecond }}
      >
        <div className="h-0 w-0 border-x-[6px] border-t-[8px] border-x-transparent border-t-playhead" />
      </div>
    </div>
  );
}
