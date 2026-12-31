/**
 * Timeline timebase.
 *
 * All timeline positions and durations are integer "ticks" on a rational
 * timebase of 1/600 s. 600 is the least common multiple of every supported
 * frame rate (24, 25, 30, 50, 60), so one frame is always a whole number of
 * ticks (25, 24, 20, 12, 10). Integer arithmetic means no floating-point
 * drift: splitting, trimming and moving a clip any number of times lands on
 * exactly the same frame boundaries.
 */
import type { FrameRate } from "./model";

export const TICKS_PER_SECOND = 600;

export function ticksPerFrame(fps: FrameRate): number {
  return TICKS_PER_SECOND / fps;
}

/** Rounds a tick value to the nearest frame boundary. */
export function snapToFrame(ticks: number, fps: FrameRate): number {
  const tpf = ticksPerFrame(fps);
  return Math.round(ticks / tpf) * tpf;
}

/** Largest frame boundary that is <= ticks. */
export function floorToFrame(ticks: number, fps: FrameRate): number {
  const tpf = ticksPerFrame(fps);
  return Math.floor(ticks / tpf) * tpf;
}

export function secondsToTicks(seconds: number): number {
  return Math.round(seconds * TICKS_PER_SECOND);
}

export function ticksToSeconds(ticks: number): number {
  return ticks / TICKS_PER_SECOND;
}

export function framesToTicks(frames: number, fps: FrameRate): number {
  return frames * ticksPerFrame(fps);
}

export function ticksToFrames(ticks: number, fps: FrameRate): number {
  return Math.round(ticks / ticksPerFrame(fps));
}

export function isValidTicks(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** HH:MM:SS:FF timecode, computed with integers only. */
export function formatTicksTimecode(ticks: number, fps: FrameRate): string {
  const totalFrames = Math.max(0, ticksToFrames(ticks, fps));
  const ff = totalFrames % fps;
  const totalSeconds = Math.floor(totalFrames / fps);
  const ss = totalSeconds % 60;
  const mm = Math.floor(totalSeconds / 60) % 60;
  const hh = Math.floor(totalSeconds / 3600);
  return [hh, mm, ss, ff].map((n) => String(n).padStart(2, "0")).join(":");
}

/**
 * Reads a time typed by the user: "HH:MM:SS:FF" (timecode), or seconds with
 * optional minutes/hours ("75.5", "1:15.5", "0:01:15,500"). Returns ticks on
 * the frame grid, or null if it can't be read.
 */
export function parseTimecode(text: string, fps: FrameRate): number | null {
  const t = text.trim();
  if (!t) return null;
  const parts = t.split(":");
  if (parts.length === 4) {
    if (!parts.every((p) => /^\d+$/.test(p))) return null;
    const [h, m, s, f] = parts.map(Number) as [number, number, number, number];
    if (m >= 60 || s >= 60 || f >= fps) return null;
    return ((h * 3600 + m * 60 + s) * fps + f) * ticksPerFrame(fps);
  }
  if (parts.length > 3) return null;
  const last = (parts.pop() as string).replace(",", ".");
  if (!/^\d+(\.\d*)?$/.test(last) || !parts.every((p) => /^\d+$/.test(p))) return null;
  let seconds = Number(last);
  let scale = 60;
  for (let i = parts.length - 1; i >= 0; i--) {
    seconds += Number(parts[i]) * scale;
    scale *= 60;
  }
  return snapToFrame(secondsToTicks(seconds), fps);
}
