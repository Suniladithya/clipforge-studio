/**
 * Time series of a layer property over output frames, as sent to the Rust
 * renderer: knots (frame index, value) joined by straight lines, holding
 * outside the first and last knot. Sampled once per frame from the evaluator,
 * then compressed: a constant becomes one knot, a linear ramp two, and curves
 * keep only as many knots as needed to stay within a tolerance.
 */

export interface Series {
  /** Absolute output frame indices, strictly increasing. */
  f: number[];
  /** Values at those frames. */
  v: number[];
}

/**
 * Compresses per-frame samples (`values[i]` at frame `start + i`) into knots,
 * every sample within `tol` of the result. Linear time: each segment keeps the
 * range of slopes that still fits all its samples (a "cone"), and ends when
 * the next sample would empty it.
 */
export function compress(values: readonly number[], start: number, tol: number): Series {
  const n = values.length;
  if (n === 0) return { f: [], v: [] };
  const f: number[] = [start];
  const v: number[] = [values[0] as number];
  let a = 0; // anchor index
  let av = values[0] as number;
  let lo = -Infinity;
  let hi = Infinity;
  for (let i = 1; i < n; i++) {
    const d = i - a;
    const x = values[i] as number;
    const nlo = Math.max(lo, (x - tol - av) / d);
    const nhi = Math.min(hi, (x + tol - av) / d);
    if (nlo <= nhi) {
      lo = nlo;
      hi = nhi;
      continue;
    }
    // Sample i doesn't fit: end the segment at i - 1 on the cone's middle slope.
    const end = i - 1;
    const slope = end === a ? 0 : (lo + hi) / 2;
    const ev = end === a ? av : av + slope * (end - a);
    if (end !== a) {
      f.push(start + end);
      v.push(ev);
    }
    a = end;
    av = ev;
    const d2 = i - a;
    lo = (x - tol - av) / d2;
    hi = (x + tol - av) / d2;
  }
  const last = n - 1;
  if (last !== a) {
    const slope = (lo + hi) / 2;
    f.push(start + last);
    v.push(av + slope * (last - a));
  }
  // A flat line is one knot.
  if (v.every((x) => Math.abs(x - (v[0] as number)) <= tol)) return { f: [start], v: [v[0] as number] };
  return { f, v };
}

/** Value at `frame` (linear between knots, holding outside). */
export function seriesAt(s: Series, frame: number): number {
  const { f, v } = s;
  if (f.length === 0) return 0;
  if (frame <= (f[0] as number)) return v[0] as number;
  const last = f.length - 1;
  if (frame >= (f[last] as number)) return v[last] as number;
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((f[mid] as number) <= frame) lo = mid;
    else hi = mid;
  }
  const f0 = f[lo] as number;
  const f1 = f[hi] as number;
  return (v[lo] as number) + (((v[hi] as number) - (v[lo] as number)) * (frame - f0)) / (f1 - f0);
}

export const constant = (frame: number, value: number): Series => ({ f: [frame], v: [value] });
