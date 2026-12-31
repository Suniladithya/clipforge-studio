import { describe, expect, it } from "vitest";
import { ease, shiftAnimated, valueAt } from "../animation";
import type { AnimatedValue, MediaClip } from "../model";
import {
  addEffect,
  clearKeyframes,
  getAnimated,
  moveEffect,
  moveKeyframe,
  removeEffect,
  setEffectEnabled,
  setKeyframeEasing,
  setParam,
  setSpeed,
  setSpeedRamp,
  setTransition,
  splitClips,
  toggleKeyframe,
  trimClip,
  updateAudio,
  updateClipProps,
  updateText,
  createTextClip,
} from "../operations";
import { parseProjectDocument, toDocument } from "../serialize";
import { maxDurationInSource, sourceOffset, sourceSpan, sourceTimeAt } from "../speed";
import { S, expectValid, project, seqIds, videoClip, withClips } from "./fixtures";

const kf = (pairs: [number, number][], easing: "linear" | "hold" | "easeIn" | "easeOut" | "easeInOut" = "linear"): AnimatedValue => ({
  value: 0,
  keyframes: pairs.map(([t, v]) => ({ time: t, value: v, easing })),
});
const media = (p: ReturnType<typeof project>, id: string) => p.clips[id] as MediaClip;

describe("keyframes", () => {
  it("interpolates with easing and holds outside the keys", () => {
    const av = kf([[S(1), 0], [S(3), 100]]);
    expect([valueAt(av, 0), valueAt(av, S(2)), valueAt(av, S(5))]).toEqual([0, 50, 100]);
    expect(valueAt({ ...av, keyframes: av.keyframes.map((k) => ({ ...k, easing: "easeIn" as const })) }, S(2))).toBe(25);
    expect(valueAt({ ...av, keyframes: av.keyframes.map((k) => ({ ...k, easing: "hold" as const })) }, S(2.9))).toBe(0);
    expect([ease("easeOut", 0.5), ease("easeInOut", 0.25), ease("easeInOut", 0.75)]).toEqual([0.75, 0.125, 0.875]);
  });

  it("set on an animated value creates/updates the keyframe at the playhead; static otherwise", () => {
    let p = withClips(project(), videoClip("a", "V1", 2, 4));
    p = setParam(p, ["a"], { param: "opacity" }, 0.5, S(3));
    expect(p.clips.a!.params.opacity).toEqual({ value: 0.5, keyframes: [] });
    p = toggleKeyframe(p, "a", { param: "opacity" }, S(2)); // key at clip start with current value
    p = setParam(p, ["a"], { param: "opacity" }, 1, S(5)); // animated now: adds a key at 3 s into the clip
    const av = getAnimated(p.clips.a!, { param: "opacity" });
    expect(av.keyframes.map((k) => [k.time, k.value])).toEqual([[0, 0.5], [S(3), 1]]);
    expect(valueAt(av, S(1.5))).toBeCloseTo(0.75);
    p = toggleKeyframe(p, "a", { param: "opacity" }, S(5)); // removes it
    expect(getAnimated(p.clips.a!, { param: "opacity" }).keyframes).toHaveLength(1);
    expectValid(p);
  });

  it("clamps built-in values, moves keyframes on the frame grid, sets easing and clears", () => {
    let p = withClips(project(), videoClip("a", "V1", 0, 4));
    p = setParam(p, ["a"], { param: "scale" }, 99, 0);
    expect(p.clips.a!.params.scale!.value).toBe(5);
    p = toggleKeyframe(p, "a", { param: "rotation" }, 0);
    p = setParam(p, ["a"], { param: "rotation" }, 90, S(2));
    p = moveKeyframe(p, "a", { param: "rotation" }, 1, S(3) + 7);
    p = setKeyframeEasing(p, "a", { param: "rotation" }, 0, "easeInOut");
    const av = getAnimated(p.clips.a!, { param: "rotation" });
    expect(av.keyframes.map((k) => [k.time, k.easing])).toEqual([[0, "easeInOut"], [S(3), "linear"]]);
    p = clearKeyframes(p, "a", { param: "rotation" }, S(1.5));
    expect(getAnimated(p.clips.a!, { param: "rotation" })).toEqual({ value: 45, keyframes: [] });
    expectValid(p);
  });

  it("shifting keeps the curve identical inside the new range", () => {
    const av = kf([[0, 0], [S(4), 40]], "easeIn");
    const s = shiftAnimated(av, S(1), S(2));
    for (const t of [0, 0.5, 1, 2]) expect(valueAt(s, S(t))).toBeCloseTo(valueAt(av, S(t + 1)), 0);
  });
});

describe("speed", () => {
  it("source offset integrates constant and ramped speed", () => {
    const c: MediaClip = { ...videoClip("a", "V1", 0, 4), params: { speed: { value: 2, keyframes: [] } } };
    expect(sourceOffset(c, S(1))).toBe(S(2));
    const ramp: MediaClip = { ...c, params: { speed: kf([[0, 1], [S(4), 3]]) } };
    expect(sourceSpan(ramp)).toBeCloseTo(S(8)); // average speed 2 over 4 s
    expect(sourceOffset(ramp, S(2))).toBeCloseTo(S(3)); // 1→2 over 2 s
    expect(sourceOffset(ramp, -S(1))).toBe(-S(1)); // before the first key: speed 1
    expect(maxDurationInSource({ ...ramp, sourceDuration: S(10) })).toBeCloseTo(S(4) + S(2) / 3);
  });

  it("constant speed keeps the source span and changes the clip length", () => {
    let p = withClips(project(), videoClip("a", "V1", 0, 4));
    p = toggleKeyframe(p, "a", { param: "opacity" }, S(2));
    p = setSpeed(p, "a", 2);
    const a = media(p, "a");
    expect([a.duration, Math.round(sourceSpan(a))]).toEqual([S(2), S(4)]);
    expect(getAnimated(a, { param: "opacity" }).keyframes[0]!.time).toBe(S(1)); // content-anchored
    expectValid(p);
    // Slowing down is limited by the next clip on the track.
    let q = withClips(project(), videoClip("a", "V1", 0, 4), videoClip("b", "V1", 6, 2));
    q = setSpeed(q, "a", 0.5);
    expect(media(q, "a").duration).toBe(S(6));
    expectValid(q);
  });

  it("a ramp is shortened when the source runs out, and splits keep the mapping", () => {
    let p = withClips(project(), videoClip("a", "V1", 0, 6, 10));
    p = setSpeedRamp(p, "a", 1, 4); // 6 s at avg 2.5 = 15 s > 10 s of source
    const a = media(p, "a");
    expect(sourceSpan(a)).toBeLessThanOrEqual(S(10));
    expectValid(p);
    const before = (t: number) => sourceTimeAt(a, t);
    const { project: q, created } = splitClips(p, ["a"], S(2), seqIds());
    const left = media(q, "a");
    const right = media(q, created[0]!);
    expect(sourceTimeAt(left, S(1))).toBeCloseTo(before(S(1)), 0);
    expect(sourceTimeAt(right, S(1))).toBeCloseTo(before(S(3)), -1); // within a tick or two (rounded in point)
    expectValid(q);
  });

  it("trimming outward respects speed and source limits", () => {
    const base = withClips(project(), { ...videoClip("a", "V1", 5, 2, 10), sourceIn: S(4), params: { speed: { value: 2, keyframes: [] } } });
    const left = media(trimClip(base, "a", "start", 0), "a");
    expect([left.start, left.sourceIn]).toEqual([S(3), 0]); // 4 s of source at 2× = 2 s of timeline
    const right = media(trimClip(base, "a", "end", S(20)), "a");
    expect(right.start + right.duration).toBe(S(8)); // (10 - 4) s source at 2× = 3 s
    expectValid(trimClip(base, "a", "end", S(20)));
  });
});

describe("effects, transitions, audio, crop, text", () => {
  it("adds, toggles, reorders and removes effects; effect params animate", () => {
    let p = withClips(project(), videoClip("a", "V1", 0, 4));
    p = addEffect(p, "a", { id: "e1", type: "blur", enabled: true, params: { radius: { value: 5, keyframes: [] } } });
    p = addEffect(p, "a", { id: "e2", type: "sepia", enabled: true, params: { amount: { value: 1, keyframes: [] } } });
    p = moveEffect(p, "a", "e2", -1);
    expect(p.clips.a!.effects.map((e) => e.id)).toEqual(["e2", "e1"]);
    p = setEffectEnabled(p, "a", "e1", false);
    p = setParam(p, ["a"], { effectId: "e1", param: "radius" }, 12, 0);
    expect(p.clips.a!.effects[1]).toMatchObject({ enabled: false, params: { radius: { value: 12 } } });
    p = removeEffect(p, "a", "e2");
    expect(p.clips.a!.effects.map((e) => e.id)).toEqual(["e1"]);
    expectValid(p);
  });

  it("transitions fit inside the clip together", () => {
    let p = withClips(project(), videoClip("a", "V1", 0, 2));
    p = setTransition(p, "a", "in", { id: "t", type: "slide", duration: S(1.5), direction: "left" });
    p = setTransition(p, "a", "out", { id: "u", type: "fade", duration: S(1), direction: "left" });
    expect([p.clips.a!.transitionIn!.duration, p.clips.a!.transitionOut!.duration]).toEqual([S(1.5), S(0.5)]);
    p = setTransition(p, "a", "in", null);
    expect(p.clips.a!.transitionIn).toBeNull();
    expectValid(p);
  });

  it("audio fades, mute, crop and flip are stored and clamped", () => {
    let p = withClips(project(), videoClip("a", "V1", 0, 4));
    p = updateAudio(p, ["a"], { fadeIn: S(3), fadeOut: S(3), muted: true });
    expect(media(p, "a").audio).toEqual({ fadeIn: S(3), fadeOut: S(1), muted: true });
    p = updateClipProps(p, ["a"], { crop: { left: 0.6, top: 0.1, right: 0.6, bottom: 0 }, flipH: true });
    expect(p.clips.a!.crop).toEqual({ left: 0.6, top: 0.1, right: 0.35, bottom: 0 });
    expect(p.clips.a!.flipH).toBe(true);
    // Splitting keeps the fade only on the outer edges.
    const { project: q, created } = splitClips(p, ["a"], S(2), seqIds());
    expect(media(q, "a").audio).toMatchObject({ fadeIn: S(2), fadeOut: 0 });
    expect(media(q, created[0]!).audio).toMatchObject({ fadeIn: 0, fadeOut: S(1) });
    expectValid(q);
  });

  it("text style edits are clamped", () => {
    let p = withClips(project(), createTextClip("V1", 0, 30, () => "t"));
    p = updateText(p, "t", { outlineWidth: 99, shadowX: -999, align: "left", animIn: { type: "pop", duration: S(9) } });
    const t = p.clips.t!;
    expect(t.kind === "text" && [t.text.outlineWidth, t.text.shadowX, t.text.align, t.text.animIn.duration]).toEqual([40, -200, "left", S(2.5)]);
  });
});

describe("documents", () => {
  it("round-trips everything in schema v2", () => {
    let p = withClips(project(), videoClip("a", "V1", 0, 4), createTextClip("V2", 0, 30, () => "t"));
    p = setSpeedRamp(p, "a", 1, 2);
    p = addEffect(p, "a", { id: "e", type: "glitch", enabled: true, params: { amount: kf([[0, 0], [S(1), 1]]) } });
    p = setTransition(p, "a", "in", { id: "x", type: "wipe", duration: S(1), direction: "up" });
    p = updateClipProps(p, ["a"], { crop: { left: 0.1, top: 0, right: 0, bottom: 0.2 }, flipV: true });
    p = updateText(p, "t", { background: "#00000080", shadowBlur: 8, animOut: { type: "typewriter", duration: S(1) } });
    const back = parseProjectDocument(toDocument(p));
    expect(back).toEqual({ ok: true, project: p });
  });

  it("upgrades a v1 document", () => {
    const v1 = {
      schemaVersion: 1,
      name: "Old",
      settings: { aspectRatio: "16:9", frameRate: 30 },
      tracks: [{ id: "V1", kind: "video", name: "Video 1", height: 64, muted: false, locked: false, hidden: false }],
      clips: {
        a: { id: "a", trackId: "V1", name: "a", kind: "video", start: 0, duration: 600, assetId: 1, sourceIn: 0, sourceDuration: 1200, effects: [], transitionIn: null, transitionOut: null },
        t: { id: "t", trackId: "V1", name: "T", kind: "text", start: 600, duration: 600, text: { content: "Hi", fontSize: 50, color: "#fff", bold: false }, effects: [], transitionIn: null, transitionOut: null },
      },
    };
    const r = parseProjectDocument(JSON.stringify(v1));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.project.schemaVersion).toBe(3);
    expect(r.project.markers).toEqual([]);
    expect(r.project.tracks[0]?.subtitles).toBe(false);
    expect(r.project.clips.a).toMatchObject({ params: {}, flipH: false, audio: { fadeIn: 0, fadeOut: 0, muted: false } });
    expect(r.project.clips.t).toMatchObject({ text: { content: "Hi", fontSize: 50, fontFamily: "Segoe UI", align: "center" } });
  });

  it("rejects bad values in v2", () => {
    const p = withClips(project(), videoClip("a", "V1", 0, 4));
    const doc = JSON.parse(toDocument(p));
    doc.clips.a.params = { bogus: { value: 1, keyframes: [] } };
    expect(parseProjectDocument(JSON.stringify(doc)).ok).toBe(false);
    doc.clips.a.params = { opacity: { value: 1, keyframes: [{ time: S(9), value: 1, easing: "linear" }] } };
    const r = parseProjectDocument(JSON.stringify(doc));
    expect(r.ok === false && r.error).toMatch(/keyframe outside/);
  });
});
