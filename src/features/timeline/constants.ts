export const TRACK_HEADER_WIDTH = 176;
export const RULER_HEIGHT = 28;
/** Width of the trim handle hit area at each clip edge. */
export const TRIM_HANDLE_PX = 6;
/** Height of the drop zone under the last track (drop there = new track). */
export const NEW_TRACK_ZONE_PX = 48;
/** Extra empty time after the last clip, so there is room to drag past it. */
export const TAIL_SECONDS = 120;
export const MIN_CONTENT_SECONDS = 300;

/** Candidate spacings (seconds) between labelled ruler ticks. */
const MAJOR_INTERVALS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600] as const;
const MIN_LABEL_SPACING_PX = 72;

/** Smallest labelled tick interval that keeps labels at least ~72px apart. */
export function majorIntervalFor(pxPerSecond: number): number {
  return MAJOR_INTERVALS.find((s) => s * pxPerSecond >= MIN_LABEL_SPACING_PX) ?? 600;
}
