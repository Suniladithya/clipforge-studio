import { describe, expect, it } from "vitest";
import { type MediaClip, type TextClip, clipEnd } from "../model";
import { sourceOut } from "../speed";
import { valueAt } from "../animation";
import {
  addClip,
  addTrack,
  clearRange,
  clipsOnTrack,
  createMediaClip,
  createTextClip,
  deleteClips,
  duplicateClips,
  findFreeSlot,
  moveClips,
  projectDuration,
  removeTrack,
  setFrameRate,
  splitClips,
  trimClip,
  updateText,
  updateTrack,
} from "../operations";
import { S, asset, expectValid, project, seqIds, videoClip, withClips } from "./fixtures";

const media = (p: ReturnType<typeof project>, id: string) => p.clips[id] as MediaClip;

describe("creating clips", () => {
  it("uses the full source length, floored to whole frames", () => {
    const c = createMediaClip(asset({ durationSeconds: 8.05 }), "video", "V1", 0, 30)!;
    expect(c.sourceDuration).toBe(4830);
    expect(c.duration).toBe(4820); // 241 frames at 30 fps
    expect(c.sourceIn).toBe(0);
  });

  it("gives images and text a 5 s default and no source limit", () => {
    const img = createMediaClip(asset({ kind: "image", durationSeconds: null }), "video", "V1", 0, 30)!;
    expect(img.kind).toBe("image");
    expect(img.duration).toBe(S(5));
    expect(img.sourceDuration).toBeNull();
    expect(createTextClip("V1", 0, 30).duration).toBe(S(5));
  });

  it("takes the sound of a video onto an audio track, but refuses invalid pairs", () => {
    expect(createMediaClip(asset(), "audio", "A1", 0, 30)?.kind).toBe("audio");
    expect(createMediaClip(asset({ audioCodec: null }), "audio", "A1", 0, 30)).toBeNull();
    expect(createMediaClip(asset({ kind: "audio" }), "video", "V1", 0, 30)).toBeNull();
    expect(createMediaClip(asset({ kind: "image" }), "audio", "A1", 0, 30)).toBeNull();
    expect(createMediaClip(asset({ status: "processing" }), "video", "V1", 0, 30)).toBeNull();
  });
});

describe("addClip", () => {
  it("adds a clip and snaps its start to the frame grid", () => {
    const p = addClip(project(), { ...videoClip("a", "V1", 0), start: 33 });
    expect(p.clips.a!.start).toBe(40);
    expectValid(p);
  });

  it("refuses wrong-kind tracks and locked tracks (returns the same project)", () => {
    const p = project();
    const audio = createMediaClip(asset({ kind: "audio" }), "audio", "A1", 0, 30)!;
    expect(addClip(p, { ...audio, trackId: "V1" })).toBe(p);
    const locked = updateTrack(p, "V1", { locked: true });
    expect(addClip(locked, videoClip("a", "V1", 0))).toBe(locked);
  });

  it("overwrites: splits a clip it lands in the middle of, adjusting source in", () => {
    const base = withClips(project(), videoClip("a", "V1", 0, 10));
    const p = addClip(base, videoClip("b", "V1", 4, 2), seqIds("n"));
    const on = clipsOnTrack(p, "V1");
    expect(on.map((c) => [c.id, c.start, c.duration])).toEqual([
      ["a", 0, S(4)],
      ["b", S(4), S(2)],
      ["n-1", S(6), S(4)],
    ]);
    expect(media(p, "n-1").sourceIn).toBe(S(6)); // tail continues where it was
    expectValid(p);
  });
});

describe("moveClips", () => {
  it("moves a clip in time and updates the project data", () => {
    const p = moveClips(withClips(project(), videoClip("a", "V1", 0, 5)), ["a"], S(3), 0);
    expect(p.clips.a!.start).toBe(S(3));
    expect(media(p, "a").sourceIn).toBe(0); // moving never changes the source range
    expectValid(p);
  });

  it("moves between compatible tracks and keeps relative positions", () => {
    const base = withClips(project(), videoClip("a", "V1", 0, 2), videoClip("b", "V1", 5, 2));
    const p = moveClips(base, ["a", "b"], S(1), -1);
    expect([p.clips.a!.trackId, p.clips.a!.start]).toEqual(["V2", S(1)]);
    expect([p.clips.b!.trackId, p.clips.b!.start]).toEqual(["V2", S(6)]);
  });

  it("stays on the same track if the target row is the wrong kind or locked", () => {
    const base = withClips(project(), videoClip("a", "V1", 0, 2));
    expect(moveClips(base, ["a"], 0, 1)).toBe(base); // V1 -> A1 is not allowed, and no time change
    const moved = moveClips(base, ["a"], S(1), 1);
    expect([moved.clips.a!.trackId, moved.clips.a!.start]).toEqual(["V1", S(1)]);
    const locked = updateTrack(base, "V2", { locked: true });
    expect(moveClips(locked, ["a"], 0, -1)).toBe(locked);
  });

  it("clamps the group so no clip goes before 0", () => {
    const base = withClips(project(), videoClip("a", "V1", 1, 2), videoClip("b", "V2", 3, 2));
    const p = moveClips(base, ["a", "b"], S(-5), 0);
    expect(p.clips.a!.start).toBe(0);
    expect(p.clips.b!.start).toBe(S(2));
  });

  it("overwrites clips it is dropped onto (partial overlap trims them)", () => {
    const base = withClips(project(), videoClip("a", "V1", 0, 4), videoClip("b", "V1", 6, 4));
    const p = moveClips(base, ["b"], S(-3), 0); // b now 3..7 overlaps a's tail (0..4)
    expect([p.clips.a!.start, p.clips.a!.duration]).toEqual([0, S(3)]);
    expectValid(p);
  });

  it("does not move clips on locked tracks", () => {
    const base = updateTrack(withClips(project(), videoClip("a", "V1", 0, 2)), "V1", { locked: true });
    expect(moveClips(base, ["a"], S(1), 0)).toBe(base);
  });
});

describe("splitClips", () => {
  it("splits at the playhead and sets source in/out correctly", () => {
    const base = withClips(project(), { ...videoClip("a", "V1", 2, 6, 10), sourceIn: S(1) });
    const { project: p, created } = splitClips(base, ["a"], S(5), seqIds("r"));
    const left = media(p, "a");
    const right = media(p, created[0]!);
    expect([left.start, left.duration, left.sourceIn, sourceOut(left)]).toEqual([S(2), S(3), S(1), S(4)]);
    expect([right.start, right.duration, right.sourceIn, sourceOut(right)]).toEqual([S(5), S(3), S(4), S(7)]);
    expect(clipEnd(right)).toBe(S(8)); // total length unchanged
    expectValid(p);
  });

  it("with no selection splits every clip under the playhead on unlocked tracks", () => {
    let base = withClips(project(), videoClip("a", "V1", 0, 4), videoClip("b", "V2", 1, 4), videoClip("c", "V1", 6, 2));
    base = updateTrack(base, "V2", { locked: true });
    const { project: p, created } = splitClips(base, null, S(2));
    expect(created).toHaveLength(1); // only "a" (b is locked, c not under the playhead)
    expect(p.clips.b!.duration).toBe(S(4));
  });

  it("ignores split points on a clip's edges", () => {
    const base = withClips(project(), videoClip("a", "V1", 0, 4));
    expect(splitClips(base, ["a"], 0).project).toBe(base);
    expect(splitClips(base, ["a"], S(4)).project).toBe(base);
  });

  it("splits keyframes (animation unchanged on both sides) and keeps transitions on the outer edges", () => {
    const radius = { value: 0, keyframes: [
      { time: S(1), value: 0, easing: "linear" as const },
      { time: S(3), value: 20, easing: "linear" as const },
    ] };
    const c = {
      ...videoClip("a", "V1", 0, 4),
      effects: [{ id: "e", type: "blur" as const, enabled: true, params: { radius } }],
      transitionIn: { id: "ti", type: "dissolve" as const, duration: S(0.5), direction: "left" as const },
      transitionOut: { id: "to", type: "fade" as const, duration: S(0.5), direction: "left" as const },
    };
    const { project: p, created } = splitClips(withClips(project(), c), ["a"], S(2), seqIds());
    const left = p.clips.a!;
    const right = p.clips[created[0]!]!;
    const lk = left.effects[0]!.params.radius!;
    const rk = right.effects[0]!.params.radius!;
    expect(lk.keyframes.map((k) => [k.time, k.value])).toEqual([[S(1), 0], [S(2), 10]]); // boundary key at the cut
    expect(rk.keyframes.map((k) => [k.time, k.value])).toEqual([[0, 10], [S(1), 20]]);
    for (const t of [0, 0.5, 1.5, 1.99]) expect(valueAt(lk, S(t))).toBeCloseTo(valueAt(radius, S(t)));
    for (const t of [0, 0.5, 1, 2]) expect(valueAt(rk, S(t))).toBeCloseTo(valueAt(radius, S(t + 2)));
    expect([left.transitionIn?.id, left.transitionOut]).toEqual(["ti", null]);
    expect([right.transitionIn, right.transitionOut?.id]).toEqual([null, "to"]);
    expectValid(p);
  });
});

describe("trimClip", () => {
  it("trims the start: moves start and source in together", () => {
    const base = withClips(project(), { ...videoClip("a", "V1", 2, 6, 10), sourceIn: S(2) });
    const p = trimClip(base, "a", "start", S(3));
    const a = media(p, "a");
    expect([a.start, a.duration, a.sourceIn, sourceOut(a)]).toEqual([S(3), S(5), S(3), S(8)]);
    expectValid(p);
  });

  it("extends the start back only as far as the source allows", () => {
    const base = withClips(project(), { ...videoClip("a", "V1", 5, 4, 10), sourceIn: S(2) });
    const a = media(trimClip(base, "a", "start", 0), "a");
    expect([a.start, a.sourceIn]).toEqual([S(3), 0]);
  });

  it("trims the end and stops at the end of the source", () => {
    const base = withClips(project(), { ...videoClip("a", "V1", 0, 4, 10), sourceIn: S(3) });
    expect(media(trimClip(base, "a", "end", S(2)), "a").duration).toBe(S(2));
    const extended = media(trimClip(base, "a", "end", S(100)), "a");
    expect(sourceOut(extended)).toBe(S(10));
    expect(extended.duration).toBe(S(7));
  });

  it("stops at neighbouring clips instead of overwriting them", () => {
    const base = withClips(project(), videoClip("a", "V1", 0, 3), { ...videoClip("b", "V1", 5, 3), sourceIn: S(4) });
    expect(clipEnd(trimClip(base, "a", "end", S(9)).clips.a!)).toBe(S(5));
    expect(trimClip(base, "b", "start", S(1)).clips.b!.start).toBe(S(3));
  });

  it("never shrinks below one frame", () => {
    const base = withClips(project(), videoClip("a", "V1", 0, 3));
    expect(trimClip(base, "a", "end", -100).clips.a!.duration).toBe(20);
    expect(trimClip(base, "a", "start", S(99)).clips.a!.duration).toBe(20);
  });

  it("lets images and text be extended freely", () => {
    const img = createMediaClip(asset({ kind: "image", durationSeconds: null }), "video", "V1", S(2), 30, () => "i")!;
    const p = trimClip(trimClip(withClips(project(), img), "i", "end", S(60)), "i", "start", 0);
    expect([p.clips.i!.start, p.clips.i!.duration, (p.clips.i as MediaClip).sourceIn]).toEqual([0, S(60), 0]);
    expectValid(p);
  });

  it("is a no-op on locked tracks", () => {
    const base = updateTrack(withClips(project(), videoClip("a", "V1", 0, 3)), "V1", { locked: true });
    expect(trimClip(base, "a", "end", S(1))).toBe(base);
  });
});

describe("delete and duplicate", () => {
  it("deletes selected clips, skipping locked tracks", () => {
    let base = withClips(project(), videoClip("a", "V1", 0, 2), videoClip("b", "V2", 0, 2));
    base = updateTrack(base, "V2", { locked: true });
    const p = deleteClips(base, ["a", "b"]);
    expect(Object.keys(p.clips)).toEqual(["b"]);
  });

  it("duplicates after the selection into free space without overwriting", () => {
    const base = withClips(project(), videoClip("a", "V1", 0, 2), videoClip("blocker", "V1", 2, 1));
    const { project: p, created } = duplicateClips(base, ["a"], seqIds("d"));
    expect(created).toEqual(["d-1"]);
    expect(p.clips["d-1"]!.start).toBe(S(3)); // after the blocker, not on top of it
    expect(media(p, "d-1").sourceIn).toBe(media(p, "a").sourceIn);
    expectValid(p);
  });

  it("findFreeSlot finds the first gap that fits", () => {
    const base = withClips(project(), videoClip("a", "V1", 0, 2), videoClip("b", "V1", 3, 2));
    expect(findFreeSlot(base, "V1", 0, S(1))).toBe(S(2));
    expect(findFreeSlot(base, "V1", 0, S(2))).toBe(S(5));
  });
});

describe("tracks", () => {
  it("adds video tracks on top and audio tracks at the bottom", () => {
    const v = addTrack(project(), "video", () => "V3");
    expect(v.project.tracks[0]!.id).toBe("V3");
    const a = addTrack(project(), "audio", () => "A2");
    expect(a.project.tracks.at(-1)!.id).toBe("A2");
    expectValid(a.project);
  });

  it("removing a track removes its clips; locked tracks are protected", () => {
    const base = withClips(project(), videoClip("a", "V1", 0, 2), videoClip("b", "V2", 0, 2));
    const p = removeTrack(base, "V1");
    expect(Object.keys(p.clips)).toEqual(["b"]);
    const locked = updateTrack(base, "V1", { locked: true });
    expect(removeTrack(locked, "V1")).toBe(locked);
  });

  it("clamps track heights and ignores no-op updates", () => {
    const p = project();
    expect(updateTrack(p, "V1", { height: 5 }).tracks[1]!.height).toBe(32);
    expect(updateTrack(p, "V1", { height: 999 }).tracks[1]!.height).toBe(160);
    expect(updateTrack(p, "V1", { muted: false })).toBe(p);
  });
});

describe("text clips", () => {
  it("edits text and keeps the clip name in sync", () => {
    const t = createTextClip("V1", 0, 30, () => "t");
    const p = updateText(addClip(project(), t), "t", { content: "Hello", fontSize: 1000 });
    const clip = p.clips.t as TextClip;
    expect([clip.text.content, clip.text.fontSize, clip.name]).toEqual(["Hello", 400, "Hello"]);
  });
});

describe("overlap resolution", () => {
  it("clearRange removes covered clips and keeps partial ones", () => {
    const base = withClips(project(), videoClip("a", "V1", 0, 2), videoClip("b", "V1", 3, 1), videoClip("c", "V1", 5, 3));
    const p = clearRange(base, "V1", S(1), S(6), new Set());
    expect(clipsOnTrack(p, "V1").map((c) => [c.id, c.start, c.duration])).toEqual([
      ["a", 0, S(1)],
      ["c", S(6), S(2)],
    ]);
    expect(media(p, "c").sourceIn).toBe(S(1));
    expectValid(p);
  });
});

describe("frame rate change", () => {
  it("re-aligns clips to the new frame grid without overlaps", () => {
    // At 30 fps (20-tick frames), 1 frame = 20; switch to 24 fps (25-tick frames).
    const base = withClips(project(), { ...videoClip("a", "V1", 0), duration: 20 * 7 }, { ...videoClip("b", "V1", 0), start: 140, duration: 20 * 5 });
    const p = setFrameRate(base, 24);
    expect(p.settings.frameRate).toBe(24);
    for (const c of Object.values(p.clips)) {
      expect(c.start % 25).toBe(0);
      expect(clipEnd(c) % 25).toBe(0);
    }
    expectValid(p);
    expect(projectDuration(p)).toBeGreaterThan(0);
  });
});
