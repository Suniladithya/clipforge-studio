/**
 * Keyframe evaluation. Pure and deterministic: the preview renderer and the
 * final renderer's render plan both read values through these functions.
 */
import type { AnimatedValue, EasingCurve, Keyframe } from "./model";

export function ease(curve: EasingCurve, x: number): number {
  const t = Math.min(1, Math.max(0, x));
  switch (curve) {
    case "linear":
      return t;
    case "hold":
      return 0;
    case "easeIn":
      return t * t;
    case "easeOut":
      return 1 - (1 - t) * (1 - t);
    case "easeInOut":
      return t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t);
  }
}

export const isAnimated = (av: AnimatedValue | undefined): boolean => !!av && av.keyframes.length > 0;

/** Value at clip-relative time `u` (ticks). */
export function valueAt(av: AnimatedValue, u: number): number {
  const ks = av.keyframes;
  if (ks.length === 0) return av.value;
  const first = ks[0] as Keyframe;
  if (u <= first.time) return first.value;
  const last = ks[ks.length - 1] as Keyframe;
  if (u >= last.time) return last.value;
  // Few keyframes per value: a linear scan is fastest.
  for (let i = 1; i < ks.length; i++) {
    const b = ks[i] as Keyframe;
    if (u < b.time) {
      const a = ks[i - 1] as Keyframe;
      const x = (u - a.time) / (b.time - a.time);
      return a.value + (b.value - a.value) * ease(a.easing, x);
    }
  }
  return last.value;
}

/** Keyframe index at `u` (within `tolerance` ticks), or -1. */
export function keyframeIndexAt(av: AnimatedValue, u: number, tolerance: number): number {
  return av.keyframes.findIndex((k) => Math.abs(k.time - u) <= tolerance);
}

/** Sets the value at `u`: a keyframe when animated (added or replaced), else the static value. */
export function setValueAt(av: AnimatedValue, u: number, value: number, tolerance: number): AnimatedValue {
  if (av.keyframes.length === 0) return av.value === value ? av : { value, keyframes: [] };
  const i = keyframeIndexAt(av, u, tolerance);
  if (i >= 0) {
    const k = av.keyframes[i] as Keyframe;
    if (k.value === value) return av;
    return { ...av, keyframes: av.keyframes.map((x, j) => (j === i ? { ...x, value } : x)) };
  }
  return withKeyframe(av, { time: u, value, easing: "linear" });
}

export function withKeyframe(av: AnimatedValue, k: Keyframe): AnimatedValue {
  const keyframes = [...av.keyframes.filter((x) => x.time !== k.time), k].sort((a, b) => a.time - b.time);
  return { ...av, keyframes };
}

/** Removes keyframes; when the last one goes, the value freezes at what it was at `u`. */
export function withoutKeyframe(av: AnimatedValue, index: number, u: number): AnimatedValue {
  const keyframes = av.keyframes.filter((_, i) => i !== index);
  return keyframes.length === 0 ? { value: valueAt(av, u), keyframes } : { ...av, keyframes };
}

/**
 * The value as seen by the part [offset, offset + duration] of a clip, in the
 * new part's own time. Boundary keyframes are inserted where the old curve
 * continued past the new edges, so the visible animation doesn't change.
 * Negative offsets (extending the clip to the left) shift keyframes right.
 */
export function shiftAnimated(av: AnimatedValue, offset: number, duration: number): AnimatedValue {
  const ks = av.keyframes;
  if (ks.length === 0) return av;
  if (offset === 0 && ks.every((k) => k.time >= 0 && k.time <= duration)) return av;
  // Work in the old clip's time, then shift.
  const from = offset;
  const to = offset + duration;
  const inside = ks.filter((k) => k.time >= from && k.time <= to);
  const out: Keyframe[] = [];
  const firstInside = inside[0]?.time ?? to;
  const lastInside = inside.at(-1)?.time ?? from;
  if (ks.some((k) => k.time < from) && firstInside !== from) {
    out.push(...resample(av, from, Math.min(firstInside, ks.find((k) => k.time > from)?.time ?? to, to)));
  }
  out.push(...inside);
  if (ks.some((k) => k.time > to) && lastInside !== to) {
    const segStart = Math.max(lastInside, [...ks].reverse().find((k) => k.time < to)?.time ?? from, from);
    const tail = resample(av, segStart, to);
    out.push(...(tail[0]?.time === out.at(-1)?.time ? tail.slice(1) : tail));
  }
  // Cuts inside a single segment produce both ends from one resample; drop duplicates.
  const unique = out.filter((k, i) => i === 0 || k.time !== (out[i - 1] as Keyframe).time);
  return { ...av, keyframes: unique.map((k) => ({ ...k, time: k.time - offset })) };
}

/**
 * Keyframes reproducing the curve on [a, b] (old clip time). Linear and hold
 * segments are exact with one key; eased segments are approximated with 8
 * linear pieces (error well under 1% of the change).
 */
function resample(av: AnimatedValue, a: number, b: number): Keyframe[] {
  const seg = [...av.keyframes].reverse().find((k) => k.time <= a);
  const easing = seg?.easing ?? "linear";
  if (easing === "linear" || easing === "hold" || b <= a) {
    const keys: Keyframe[] = [{ time: a, value: valueAt(av, a), easing }];
    if (b > a && !av.keyframes.some((k) => k.time === b)) keys.push({ time: b, value: valueAt(av, b), easing: "linear" });
    return keys;
  }
  const n = 8;
  const keys: Keyframe[] = [];
  for (let i = 0; i <= n; i++) {
    const t = Math.round(a + ((b - a) * i) / n);
    if (keys.at(-1)?.time === t) continue;
    if (i === n && av.keyframes.some((k) => k.time === t)) break;
    keys.push({ time: t, value: valueAt(av, t), easing: "linear" });
  }
  return keys;
}

/** Scales keyframe times (clip retimed by a speed change), clamped to [0, duration]. */
export function scaleAnimated(av: AnimatedValue, factor: number, duration: number): AnimatedValue {
  if (av.keyframes.length === 0 || factor === 1) return av;
  const seen = new Set<number>();
  const keyframes = av.keyframes
    .map((k) => ({ ...k, time: Math.min(duration, Math.max(0, Math.round(k.time * factor))) }))
    .filter((k) => (seen.has(k.time) ? false : (seen.add(k.time), true)));
  return { ...av, keyframes };
}
