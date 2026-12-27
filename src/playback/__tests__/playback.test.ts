import { describe, expect, it } from "vitest";
import { createTextClip, updateTrack } from "@/timeline/operations";
import { S, project, videoClip, withClips } from "@/timeline/__tests__/fixtures";
import type { MediaClip } from "@/timeline/model";
import { PlaybackClock } from "../clock";
import { containRect, frameAt, mediaTimeAt, playbackRange, upcomingMediaClips } from "../compositor";

const audioClip = (id: string, trackId: string, startSec: number, durSec: number): MediaClip => ({
  ...videoClip(id, "V1", startSec, durSec),
  kind: "audio",
  trackId,
});

describe("frameAt", () => {
  it("sequential clips: exactly one is active at any time, with the right source time", () => {
    const a = { ...videoClip("a", "V1", 0, 5), sourceIn: S(1) };
    const b = { ...videoClip("b", "V1", 5, 5), sourceIn: S(2) };
    const p = withClips(project(), a, b);
    expect(frameAt(p, S(2)).layers.map((l) => l.clip.id)).toEqual(["a"]);
    const atCut = frameAt(p, S(5));
    expect(atCut.layers.map((l) => l.clip.id)).toEqual(["b"]); // end is exclusive
    expect(atCut.layers[0]).toMatchObject({ kind: "video", mediaTime: 2 });
    expect(frameAt(p, S(4.5)).layers[0]).toMatchObject({ mediaTime: 5.5 });
    expect(frameAt(p, S(10)).layers).toEqual([]);
  });

  it("overlapping clips on different tracks stack bottom to top", () => {
    const p = withClips(
      project(), // tracks: V2 (top), V1, A1
      videoClip("low", "V1", 0, 10),
      videoClip("high", "V2", 2, 3),
      createTextClip("V2", S(6), 30, () => "title"),
    );
    expect(frameAt(p, S(3)).layers.map((l) => l.clip.id)).toEqual(["low", "high"]);
    expect(frameAt(p, S(6)).layers.map((l) => [l.kind, l.clip.id])).toEqual([
      ["video", "low"],
      ["text", "title"],
    ]);
  });

  it("hidden tracks are not drawn but still play sound; muted tracks are muted", () => {
    let p = withClips(project(), videoClip("v", "V1", 0, 5), audioClip("m", "A1", 0, 5));
    p = updateTrack(updateTrack(p, "V1", { hidden: true }), "A1", { muted: true });
    const f = frameAt(p, S(1));
    expect(f.layers).toEqual([]);
    expect(f.audio.map((s) => [s.clip.id, s.muted])).toEqual([
      ["m", true],
      ["v", false],
    ]);
  });

  it("solo shows only the selected clips", () => {
    const p = withClips(project(), videoClip("a", "V1", 0, 10), videoClip("b", "V2", 0, 10));
    expect(frameAt(p, S(1), new Set(["b"])).layers.map((l) => l.clip.id)).toEqual(["b"]);
  });

  it("images and text have no media time; audio clips are not drawn", () => {
    const img: MediaClip = { ...videoClip("i", "V1", 0, 5), kind: "image", sourceDuration: null };
    const p = withClips(project(), img, audioClip("m", "A1", 0, 5));
    const f = frameAt(p, S(1));
    expect(f.layers).toEqual([{ kind: "image", clip: img, track: p.tracks[1] }]);
    expect(f.audio.map((s) => s.clip.id)).toEqual(["m"]);
  });
});

describe("helpers", () => {
  it("mediaTimeAt uses integer ticks then converts once", () => {
    const c = { ...videoClip("a", "V1", 2), sourceIn: S(1.5) };
    expect(mediaTimeAt(c, S(3))).toBe(2.5);
  });

  it("upcoming clips are those starting within the lookahead", () => {
    const p = withClips(project(), videoClip("a", "V1", 0, 5), videoClip("b", "V1", 5, 5), videoClip("c", "V2", 20, 5));
    expect(upcomingMediaClips(p, S(4), S(2)).map((c) => c.id)).toEqual(["b"]);
    expect(upcomingMediaClips(p, S(5), S(2))).toEqual([]); // b already started
  });

  it("playback range covers the sequence or the solo clips", () => {
    const p = withClips(project(), videoClip("a", "V1", 1, 5), videoClip("b", "V2", 10, 2));
    expect(playbackRange(p)).toEqual({ start: 0, end: S(12) });
    expect(playbackRange(p, new Set(["b"]))).toEqual({ start: S(10), end: S(12) });
    expect(playbackRange(p, new Set())).toEqual({ start: 0, end: 0 });
  });

  it("containRect letterboxes and pillarboxes", () => {
    expect(containRect(1920, 1080, 960, 540)).toEqual({ x: 0, y: 0, w: 960, h: 540 });
    expect(containRect(1080, 1920, 1920, 1080)).toEqual({ x: (1920 - 607.5) / 2, y: 0, w: 607.5, h: 1080 });
    expect(containRect(1000, 1000, 1600, 900)).toEqual({ x: 350, y: 0, w: 900, h: 900 });
  });
});

describe("PlaybackClock", () => {
  const fake = () => {
    let now = 1000;
    const clock = new PlaybackClock(() => now);
    return { clock, advance: (ms: number) => (now += ms) };
  };

  it("advances in real time at the chosen speed", () => {
    const { clock, advance } = fake();
    clock.start(S(10));
    advance(500);
    expect(clock.time()).toBe(S(10.5));
    clock.setSpeed(2);
    advance(500);
    expect(clock.time()).toBe(S(11.5));
    clock.setSpeed(0.25);
    advance(1000);
    expect(clock.time()).toBe(S(11.75));
  });

  it("stops, seeks and holds without losing time", () => {
    const { clock, advance } = fake();
    clock.start(0);
    advance(1000);
    clock.hold(true);
    advance(700); // stalled: time does not move
    expect(clock.time()).toBe(S(1));
    clock.hold(false);
    advance(500);
    expect(clock.time()).toBe(S(1.5));
    clock.seek(S(30));
    advance(100);
    expect(clock.time()).toBe(S(30.1));
    expect(clock.stop()).toBe(S(30.1));
    advance(1000);
    expect(clock.time()).toBe(S(30.1));
  });
});
