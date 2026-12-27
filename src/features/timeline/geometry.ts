/** Pixel geometry of the timeline: viewport mapping and track rows. */
import type { Track } from "@/timeline/model";
import { RULER_HEIGHT, TRACK_HEADER_WIDTH } from "./constants";

let viewport: HTMLElement | null = null;

/** The scroll container of the timeline (set by TimelinePanel). */
export function registerViewport(el: HTMLElement | null): void {
  viewport = el;
}

export function getViewport(): HTMLElement | null {
  return viewport;
}

/**
 * Converts a client (window) point to timeline content coordinates:
 * x = pixels from time zero, y = pixels from the top of the first track.
 */
export function clientToContent(clientX: number, clientY: number): { x: number; y: number } | null {
  if (!viewport) return null;
  const rect = viewport.getBoundingClientRect();
  return {
    x: clientX - rect.left + viewport.scrollLeft - TRACK_HEADER_WIDTH,
    y: clientY - rect.top + viewport.scrollTop - RULER_HEIGHT,
  };
}

/** Top offset of each track row, plus the total height. */
export function trackTops(tracks: readonly Track[]): { tops: number[]; total: number } {
  const tops: number[] = [];
  let y = 0;
  for (const t of tracks) {
    tops.push(y);
    y += t.height;
  }
  return { tops, total: y };
}

/** Index of the row at content y, clamped to existing rows (-1 if no tracks). */
export function trackIndexAtY(tracks: readonly Track[], y: number): number {
  if (tracks.length === 0) return -1;
  let top = 0;
  for (let i = 0; i < tracks.length; i++) {
    top += (tracks[i] as Track).height;
    if (y < top) return i;
  }
  return tracks.length - 1;
}
