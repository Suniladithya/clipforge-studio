import { useCallback, useEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { cn } from "@/lib/cn";

interface SplitterProps {
  /** "vertical" = a vertical bar that resizes widths; "horizontal" resizes heights. */
  orientation: "vertical" | "horizontal";
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  /** Set when dragging right/down should make the panel smaller (right panel, bottom timeline). */
  invert?: boolean;
  /** Double-click restores this value. */
  defaultValue?: number;
  label: string;
}

const KEY_STEP = 16;

/**
 * Accessible drag handle for resizing panels. Pointer moves are batched into one
 * update per animation frame so dragging stays smooth on integrated graphics.
 */
export function Splitter({
  orientation,
  value,
  min,
  max,
  onChange,
  invert = false,
  defaultValue,
  label,
}: SplitterProps) {
  const drag = useRef<{ start: number; startValue: number; pending: number | null } | null>(null);
  const frame = useRef<number | null>(null);
  const isVertical = orientation === "vertical";

  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  const flush = useCallback(() => {
    frame.current = null;
    const pending = drag.current?.pending;
    if (pending !== null && pending !== undefined) onChange(pending);
  }, [onChange]);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { start: isVertical ? e.clientX : e.clientY, startValue: value, pending: null };
    document.body.style.cursor = isVertical ? "col-resize" : "row-resize";
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state) return;
    const delta = (isVertical ? e.clientX : e.clientY) - state.start;
    state.pending = state.startValue + (invert ? -delta : delta);
    if (frame.current === null) frame.current = requestAnimationFrame(flush);
  };

  const endDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      flush();
    }
    drag.current = null;
    document.body.style.cursor = "";
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const grow = isVertical ? (invert ? "ArrowLeft" : "ArrowRight") : invert ? "ArrowUp" : "ArrowDown";
    const shrink = isVertical ? (invert ? "ArrowRight" : "ArrowLeft") : invert ? "ArrowDown" : "ArrowUp";
    if (e.key === grow) onChange(value + KEY_STEP);
    else if (e.key === shrink) onChange(value - KEY_STEP);
    else if (e.key === "Home") onChange(min);
    else if (e.key === "End") onChange(max);
    else return;
    e.preventDefault();
  };

  return (
    <div
      role="separator"
      aria-label={label}
      aria-orientation={isVertical ? "vertical" : "horizontal"}
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onKeyDown}
      onDoubleClick={defaultValue !== undefined ? () => onChange(defaultValue) : undefined}
      className={cn(
        "group relative z-10 flex shrink-0 touch-none items-center justify-center outline-none",
        isVertical ? "w-1.5 cursor-col-resize" : "h-1.5 cursor-row-resize",
      )}
    >
      <span
        className={cn(
          "rounded-full bg-transparent transition-colors group-hover:bg-accent/70 group-focus-visible:bg-accent group-active:bg-accent",
          isVertical ? "h-full w-0.5" : "h-0.5 w-full",
        )}
      />
    </div>
  );
}
