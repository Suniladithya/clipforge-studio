/**
 * Speed (time remapping) for media clips. The `speed` parameter is the
 * playback rate along the clip and may be keyframed (a speed ramp). The
 * source time shown at clip-relative time u is
 *
 *     sourceIn + ∫₀ᵘ speed(v) dv        (sourceIn − ∫ for a reversed clip)
 *
 * Outside the keyframes the speed holds, so the integral extends linearly
 * past both edges (used when a clip is trimmed outwards).
 */
import { ease, valueAt } from "./animation";
import type { AnimatedValue, Keyframe, MediaClip } from "./model";

export const SPEED_LIMITS = { min: 0.1, max: 4 } as const;

const CONSTANT_1: AnimatedValue = { value: 1, keyframes: [] };

export function speedValue(clip: MediaClip): AnimatedValue {
  return clip.kind === "image" ? CONSTANT_1 : (clip.params.speed ?? CONSTANT_1);
}

export function speedAt(clip: MediaClip, u: number): number {
  return valueAt(speedValue(clip), u);
}

/** ∫ of one eased segment from its start over `len` ticks (Simpson, exact for linear/quadratic eases). */
function segmentIntegral(a: Keyframe, b: Keyframe, len: number): number {
  const span = b.time - a.time;
  if (a.easing === "hold") return a.value * len;
  const f = (x: number) => a.value + (b.value - a.value) * ease(a.easing, x / span);
  if (a.easing === "linear" || a.easing === "easeIn" || a.easing === "easeOut") {
    return (len / 6) * (f(0) + 4 * f(len / 2) + f(len));
  }
  // easeInOut is piecewise quadratic around the midpoint.
  const mid = span / 2;
  if (len <= mid) return (len / 6) * (f(0) + 4 * f(len / 2) + f(len));
  return (mid / 6) * (f(0) + 4 * f(mid / 2) + f(mid)) + ((len - mid) / 6) * (f(mid) + 4 * f((mid + len) / 2) + f(len));
}

/** Source ticks advanced from the clip start to clip-relative time `u` (may be negative). */
export function sourceOffset(clip: MediaClip, u: number): number {
  const av = speedValue(clip);
  const ks = av.keyframes;
  if (ks.length === 0) return av.value * u;
  const first = ks[0] as Keyframe;
  if (u <= first.time) return first.value * u;
  let acc = first.value * first.time;
  for (let i = 1; i < ks.length; i++) {
    const a = ks[i - 1] as Keyframe;
    const b = ks[i] as Keyframe;
    if (u <= b.time) return acc + segmentIntegral(a, b, u - a.time);
    acc += segmentIntegral(a, b, b.time - a.time);
  }
  const last = ks[ks.length - 1] as Keyframe;
  return acc + last.value * (u - last.time);
}

/** Source ticks the whole clip plays. */
export function sourceSpan(clip: MediaClip): number {
  return clip.kind === "image" ? clip.duration : sourceOffset(clip, clip.duration);
}

/** +1 forwards, −1 for a reversed clip. */
export function direction(clip: MediaClip): 1 | -1 {
  return clip.reversed && clip.kind !== "image" ? -1 : 1;
}

/** Source "out" point, ticks: where playback ends (below `sourceIn` for a reversed clip). */
export function sourceOut(clip: MediaClip): number {
  return clip.sourceIn + direction(clip) * Math.round(sourceSpan(clip));
}

/** The source range the clip uses, [lo, hi) in ticks. */
export function sourceRange(clip: MediaClip): [number, number] {
  const out = sourceOut(clip);
  return clip.sourceIn <= out ? [clip.sourceIn, out] : [out, clip.sourceIn];
}

/** Source time (ticks, fractional) at clip-relative time u. */
export function sourceTimeAt(clip: MediaClip, u: number): number {
  return clip.sourceIn + direction(clip) * sourceOffset(clip, u);
}

/** Source ticks available from `sourceIn` in the playing direction. */
export function sourceAvailable(clip: MediaClip): number {
  if (clip.sourceDuration === null) return Infinity;
  return direction(clip) > 0 ? clip.sourceDuration - clip.sourceIn : clip.sourceIn;
}

/** Source ticks available *before* `sourceIn` (for extending the clip's start). */
export function sourceBehind(clip: MediaClip): number {
  if (clip.sourceDuration === null) return Infinity;
  return direction(clip) > 0 ? clip.sourceIn : clip.sourceDuration - clip.sourceIn;
}

/**
 * Longest clip-relative duration whose source stays inside the media, for
 * the clip's current speed curve. Infinity for images.
 */
export function maxDurationInSource(clip: MediaClip): number {
  if (clip.sourceDuration === null || clip.kind === "image") return Infinity;
  const avail = sourceAvailable(clip);
  const span = sourceOffset(clip, clip.duration);
  if (span <= avail) {
    const endSpeed = speedAt(clip, clip.duration);
    return clip.duration + (avail - span) / endSpeed;
  }
  // Bisection: sourceOffset is increasing (speed > 0).
  let lo = 0;
  let hi = clip.duration;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (sourceOffset(clip, mid) <= avail) lo = mid;
    else hi = mid;
  }
  return lo;
}
