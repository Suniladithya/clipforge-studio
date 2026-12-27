import { describe, expect, it } from "vitest";
import { FRAME_RATES } from "../model";
import {
  TICKS_PER_SECOND,
  floorToFrame,
  formatTicksTimecode,
  framesToTicks,
  secondsToTicks,
  snapToFrame,
  ticksPerFrame,
  ticksToFrames,
} from "../time";

describe("timebase", () => {
  it("has a whole number of ticks per frame at every supported frame rate", () => {
    for (const fps of FRAME_RATES) {
      expect(Number.isInteger(ticksPerFrame(fps))).toBe(true);
      expect(ticksPerFrame(fps) * fps).toBe(TICKS_PER_SECOND);
    }
  });

  it("does not drift: summing 100,000 frames gives exactly frames * tpf", () => {
    for (const fps of FRAME_RATES) {
      let t = 0;
      for (let i = 0; i < 100_000; i++) t += framesToTicks(1, fps);
      expect(t).toBe(100_000 * ticksPerFrame(fps));
      expect(ticksToFrames(t, fps)).toBe(100_000);
    }
  });

  it("float seconds would drift; ticks do not", () => {
    let seconds = 0;
    for (let i = 0; i < 30; i++) seconds += 1 / 30;
    expect(seconds).not.toBe(1); // 0.9999999999999999 with floats
    let ticks = 0;
    for (let i = 0; i < 30; i++) ticks += framesToTicks(1, 30);
    expect(ticks).toBe(TICKS_PER_SECOND);
  });

  it("snaps and floors to the frame grid", () => {
    expect(snapToFrame(29, 30)).toBe(20);
    expect(snapToFrame(31, 30)).toBe(40);
    expect(floorToFrame(39, 30)).toBe(20);
    expect(secondsToTicks(8.05)).toBe(4830);
  });

  it("formats timecode with integer math", () => {
    expect(formatTicksTimecode(secondsToTicks(3661) + framesToTicks(12, 25), 25)).toBe("01:01:01:12");
    expect(formatTicksTimecode(0, 60)).toBe("00:00:00:00");
  });
});
