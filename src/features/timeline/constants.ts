import type { TrackKind } from "@/types/project";

export const TRACK_HEADER_WIDTH = 176;
export const RULER_HEIGHT = 28;
export const TRACK_HEIGHT: Record<TrackKind, number> = { video: 56, audio: 44 };

/** Candidate spacings (seconds) between labelled ruler ticks. */
const MAJOR_INTERVALS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600] as const;
const MIN_LABEL_SPACING_PX = 72;

/** Smallest labelled tick interval that keeps labels at least ~72px apart. */
export function majorIntervalFor(pxPerSecond: number): number {
  return MAJOR_INTERVALS.find((s) => s * pxPerSecond >= MIN_LABEL_SPACING_PX) ?? 600;
}
