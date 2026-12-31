/** Magnetic snapping to clip edges, markers, the playhead and time zero. */
import { type Clip, type Project, clipEnd } from "./model";

/** Sorted, de-duplicated snap targets (ticks), excluding the clips being dragged. */
export function collectSnapPoints(p: Project, exclude: ReadonlySet<string>, playhead: number | null): number[] {
  const points = new Set<number>([0]);
  if (playhead !== null) points.add(playhead);
  for (const m of p.markers) points.add(m.time);
  for (const c of Object.values(p.clips)) {
    if (exclude.has(c.id)) continue;
    points.add(c.start);
    points.add(clipEnd(c));
  }
  return [...points].sort((a, b) => a - b);
}

/** Nearest point to `value` (binary search), or null if none within threshold. */
export function nearestPoint(points: readonly number[], value: number, threshold: number): number | null {
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((points[mid] as number) < value) lo = mid + 1;
    else hi = mid;
  }
  let best: number | null = null;
  for (const i of [lo - 1, lo]) {
    const pt = points[i];
    if (pt === undefined) continue;
    if (Math.abs(pt - value) <= threshold && (best === null || Math.abs(pt - value) < Math.abs(best - value))) best = pt;
  }
  return best;
}

export interface SnapResult {
  value: number;
  /** The snap point used, for drawing a guide line; null when not snapped. */
  target: number | null;
}

export function snapValue(points: readonly number[], value: number, threshold: number): SnapResult {
  const target = nearestPoint(points, value, threshold);
  return target === null ? { value, target: null } : { value: target, target };
}

/**
 * Adjusts a move delta so that the closest edge (start or end) of any dragged
 * clip lands exactly on a snap point.
 */
export function snapMoveDelta(
  clips: readonly Clip[],
  delta: number,
  points: readonly number[],
  threshold: number,
): SnapResult {
  let best: { adjust: number; target: number } | null = null;
  for (const c of clips) {
    for (const edge of [c.start + delta, clipEnd(c) + delta]) {
      const target = nearestPoint(points, edge, threshold);
      if (target === null) continue;
      const adjust = target - edge;
      if (!best || Math.abs(adjust) < Math.abs(best.adjust)) best = { adjust, target };
    }
  }
  return best ? { value: delta + best.adjust, target: best.target } : { value: delta, target: null };
}
