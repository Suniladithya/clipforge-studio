import { describe, expect, it } from "vitest";
import { makeEffect } from "@/effects/registry";
import {
  addEffect,
  createTextClip,
  setParam,
  setSpeedRamp,
  setTransition,
  toggleKeyframe,
  updateAudio,
  updateClipProps,
  updateText,
  updateTrack,
} from "@/timeline/operations";
import { S, project, videoClip, withClips } from "@/timeline/__tests__/fixtures";
import { applyColor, colorOps } from "../color";
import { type EvalContext, evaluateFrame, glitchAt, hash01 } from "../evaluate";

const ctx: EvalContext = {
  width: 1920,
  height: 1080,
  assetSize: () => ({ width: 1280, height: 720 }),
  textSize: (_s, chars, scale) => ({ width: 40 * chars * scale, height: 80 * scale }),
};
const plan = (p: ReturnType<typeof project>, sec: number, c: EvalContext = ctx) => evaluateFrame(p, S(sec), c);
const NONE = { brightness: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, exposure: 0 };

describe("colour pipeline", () => {
  it("identity, exposure, contrast, brightness", () => {
    expect(applyColor(colorOps(NONE, []), [0.2, 0.4, 0.6])).toEqual([0.2, 0.4, 0.6]);
    expect(applyColor(colorOps({ ...NONE, exposure: 1 }, []), [0.2, 0.3, 0.6])).toEqual([0.4, 0.6, 1]);
    const c = applyColor(colorOps({ ...NONE, contrast: 1 }, []), [0.25, 0.5, 0.75]);
    expect(c[0]).toBeCloseTo(0);
    expect(c[1]).toBeCloseTo(0.5);
    expect(c[2]).toBeCloseTo(1);
    expect(applyColor(colorOps({ ...NONE, brightness: 0.5 }, []), [0.1, 0.1, 0.1])[0]).toBeCloseTo(0.3);
  });

  it("saturation -1 and grayscale give luma; temperature warms", () => {
    const g = applyColor(colorOps({ ...NONE, saturation: -1 }, []), [1, 0, 0]);
    expect(g.map((v) => +v.toFixed(4))).toEqual([0.2126, 0.2126, 0.2126]);
    const warm = applyColor(colorOps({ ...NONE, temperature: 1 }, []), [0.5, 0.5, 0.5]);
    expect(warm[0]).toBeGreaterThan(0.6);
    expect(warm[2]).toBeLessThan(0.4);
  });
});

describe("evaluateFrame", () => {
  it("fits video inside the frame and applies transform keyframes", () => {
    let p = withClips(project(), videoClip("a", "V1", 0, 4));
    p = toggleKeyframe(p, "a", { param: "scale" }, 0);
    p = setParam(p, ["a"], { param: "scale" }, 0.5, S(2));
    p = setParam(p, ["a"], { param: "x" }, 0.25, 0);
    p = setParam(p, ["a"], { param: "rotation" }, 30, 0);
    const l = plan(p, 1).layers[0]!;
    expect([l.width, l.height]).toEqual([1920 * 0.75, 1080 * 0.75]);
    expect([l.cx, l.cy, l.rotation]).toEqual([960 + 480, 540, 30]);
  });

  it("crop changes the fitted size; flips are passed through", () => {
    let p = withClips(project(), videoClip("a", "V1", 0, 4));
    p = updateClipProps(p, ["a"], { crop: { left: 0.25, right: 0.25, top: 0, bottom: 0 }, flipH: true });
    const l = plan(p, 1).layers[0]!;
    // 640x720 source after crop → fits the 1080 height: 960x1080.
    expect([l.width, l.height, l.flipH]).toEqual([960, 1080, true]);
  });

  it("effects: blur scales with output, zoom grows across the clip, colour effects compose in order", () => {
    let p = withClips(project(), videoClip("a", "V1", 0, 4));
    p = addEffect(p, "a", makeEffect("blur", "b"));
    p = addEffect(p, "a", makeEffect("zoom", "z"));
    p = addEffect(p, "a", makeEffect("grayscale", "g"));
    const small = plan(p, 2, { ...ctx, width: 960, height: 540 }).layers[0]!;
    const l = plan(p, 2).layers[0]!;
    expect(l.blur).toBe(4); // radius 8 at 1080p → sigma 4
    expect(small.blur).toBe(2);
    expect(l.width).toBeCloseTo(1920 * 1.1); // zoom 0.2 halfway
    expect(applyColor(l.color, [1, 0, 0])[1]).toBeCloseTo(0.2126);
  });

  it("dissolve between adjacent clips draws the outgoing clip continuing past its end", () => {
    let p = withClips(project(), videoClip("a", "V1", 0, 4), { ...videoClip("b", "V1", 4, 4), assetId: 2 });
    p = setTransition(p, "b", "in", { id: "t", type: "dissolve", duration: S(1), direction: "left" });
    const f = plan(p, 4.5);
    expect(f.layers.map((l) => [l.key, l.opacity])).toEqual([["a#from", 1], ["b", 0.5]]);
    expect(f.layers[0]!.source).toMatchObject({ kind: "video", time: 4.5 }); // a's handle
    expect(plan(p, 5.5).layers.map((l) => l.key)).toEqual(["b"]);
  });

  it("slide, wipe and zoom transitions move, reveal and scale", () => {
    let p = withClips(project(), videoClip("a", "V1", 2, 4));
    p = setTransition(p, "a", "in", { id: "t", type: "slide", duration: S(1), direction: "left" });
    expect(plan(p, 2.25).layers[0]!.cx).toBe(960 + 0.75 * 1920);
    p = setTransition(p, "a", "in", { id: "t", type: "wipe", duration: S(1), direction: "right" });
    expect(plan(p, 2.25).layers[0]!.visible).toEqual({ x0: 0, y0: 0, x1: 0.25, y1: 1 });
    p = setTransition(p, "a", "out", { id: "u", type: "zoom", duration: S(1), direction: "left" });
    const l = plan(p, 5.5).layers[0]!;
    expect([l.opacity, l.width]).toEqual([0.5, 1920 * 0.75]);
  });

  it("text: typewriter and pop animations, style passed to the renderer", () => {
    let p = withClips(project(), createTextClip("V1", 0, 30, () => "t"));
    p = updateText(p, "t", { content: "Hello", animIn: { type: "typewriter", duration: S(1) }, animOut: { type: "pop", duration: S(1) } });
    const a = plan(p, 0.5).layers[0]!;
    expect(a.source).toMatchObject({ kind: "text", visibleChars: 2 });
    const b = plan(p, 4.5).layers[0]!; // halfway out of a 1 s pop
    expect(b.height).toBeCloseTo(80 * (0.5 + 0.5 * 0.75));
  });

  it("audio gain follows volume, fades, clip and track mute; rate follows the speed ramp", () => {
    let p = withClips(project(), videoClip("a", "V1", 0, 4));
    p = setParam(p, ["a"], { param: "volume" }, 1.5, 0);
    p = updateAudio(p, ["a"], { fadeIn: S(1), fadeOut: S(1) });
    expect(plan(p, 0.5).audio[0]!.gain).toBeCloseTo(0.75);
    expect(plan(p, 2).audio[0]!.gain).toBeCloseTo(1.5);
    expect(plan(p, 3.75).audio[0]!.gain).toBeCloseTo(0.375);
    expect(plan(updateAudio(p, ["a"], { muted: true }), 2).audio[0]!.gain).toBe(0);
    expect(plan(updateTrack(p, "V1", { muted: true }), 2).audio[0]!.gain).toBe(0);
    const ramp = setSpeedRamp(withClips(project(), videoClip("a", "V1", 0, 4)), "a", 1, 2);
    const mid = plan(ramp, 2);
    expect(mid.audio[0]!.rate).toBeCloseTo(1.5);
    expect(mid.layers[0]!.source).toMatchObject({ time: 2.5 }); // ∫ of 1→1.5 over 2 s
  });

  it("glitch is deterministic, bounded and changes over time", () => {
    expect(hash01(1, 2, 3)).toBe(hash01(1, 2, 3));
    const a = glitchAt(1, S(1))!;
    expect(a.bands).toHaveLength(12);
    expect(a.bands.every((b) => Math.abs(b) <= 0.08)).toBe(true);
    expect(glitchAt(1, S(1.02))).toEqual(a); // same 1/15 s step
    expect(glitchAt(1, S(1.5))).not.toEqual(a);
    expect(glitchAt(0, S(1))).toBeNull();
  });
});
