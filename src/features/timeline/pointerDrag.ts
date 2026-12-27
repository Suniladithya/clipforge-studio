/**
 * Pointer-event drag helper. HTML5 drag-and-drop is not used: with Tauri's
 * native file drop enabled, WebView2 on Windows disables in-page HTML5 drag
 * events, and pointer events give finer control anyway.
 *
 * - Movement under `threshold` px counts as a click (onMove never runs).
 * - Escape or pointercancel cancels (onEnd(false)).
 * - Near the left/right edge of the timeline the view auto-scrolls and
 *   onMove re-runs so the dragged thing keeps up with the content.
 */
import { TRACK_HEADER_WIDTH } from "./constants";
import { getViewport } from "./geometry";

export interface DragPoint {
  clientX: number;
  clientY: number;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
}

export interface DragHandlers {
  onMove: (p: DragPoint) => void;
  /** committed = released normally; moved = passed the threshold. */
  onEnd: (committed: boolean, moved: boolean) => void;
}

const EDGE_PX = 48;
const MAX_SCROLL_PER_FRAME = 24;

let active: (() => void) | null = null;

export function startPointerDrag(
  start: { clientX: number; clientY: number; pointerId: number },
  handlers: DragHandlers,
  { threshold = 3, autoScroll = true }: { threshold?: number; autoScroll?: boolean } = {},
): void {
  active?.(); // never two drags at once
  let moved = false;
  let last: DragPoint | null = null;
  let raf = 0;

  const toPoint = (e: PointerEvent | KeyboardEvent, x: number, y: number): DragPoint => ({
    clientX: x,
    clientY: y,
    shiftKey: e.shiftKey,
    altKey: e.altKey,
    ctrlKey: e.ctrlKey || e.metaKey,
  });

  const tick = () => {
    raf = 0;
    const vp = getViewport();
    if (!autoScroll || !moved || !last || !vp) return;
    const rect = vp.getBoundingClientRect();
    let dx = 0;
    if (last.clientX < rect.left + EDGE_PX + TRACK_HEADER_WIDTH) dx = -(rect.left + EDGE_PX + TRACK_HEADER_WIDTH - last.clientX);
    else if (last.clientX > rect.right - EDGE_PX) dx = last.clientX - (rect.right - EDGE_PX);
    if (last.clientY < rect.top || last.clientY > rect.bottom) dx = 0; // pointer left the timeline
    if (dx === 0) return;
    const before = vp.scrollLeft;
    vp.scrollLeft += Math.max(-MAX_SCROLL_PER_FRAME, Math.min(MAX_SCROLL_PER_FRAME, dx / 2));
    if (vp.scrollLeft !== before) {
      handlers.onMove(last);
      raf = requestAnimationFrame(tick);
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerId !== start.pointerId) return;
    if (!moved && Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) < threshold) return;
    moved = true;
    last = toPoint(e, e.clientX, e.clientY);
    handlers.onMove(last);
    if (!raf) raf = requestAnimationFrame(tick);
  };

  const finish = (committed: boolean) => {
    cleanup();
    handlers.onEnd(committed, moved);
  };
  const onPointerUp = (e: PointerEvent) => {
    if (e.pointerId === start.pointerId) finish(true);
  };
  const onPointerCancel = (e: PointerEvent) => {
    if (e.pointerId === start.pointerId) finish(false);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    } else if (last && (e.key === "Alt" || e.key === "Shift")) {
      // Re-evaluate snapping when a modifier changes mid-drag.
      last = toPoint(e, last.clientX, last.clientY);
      handlers.onMove(last);
    }
  };

  function cleanup() {
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerCancel);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("keyup", onKey, true);
    cancelAnimationFrame(raf);
    document.body.style.cursor = "";
    active = null;
  }

  active = () => finish(false);
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", onPointerCancel);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("keyup", onKey, true);
}

/** Snap distance in ticks for the current zoom (a fixed on-screen distance). */
export const SNAP_PX = 8;
