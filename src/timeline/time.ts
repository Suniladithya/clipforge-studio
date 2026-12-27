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
