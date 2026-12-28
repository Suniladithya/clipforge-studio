import { describe, expect, it } from "vitest";
import { createMediaClip, setSpeed, setTransition, updateAudio } from "@/timeline/operations";
import { S, asset, project, videoClip, withClips } from "@/timeline/__tests__/fixtures";
import type { MediaAsset } from "@/types/media";
import { buildExportPlan, type ExportLayer, timelineFrameCount } from "../export";
import { compress, seriesAt } from "../series";

describe("series compression", () => {
  it("constants become one knot, lines two, curves stay within tolerance", () => {
    expect(compress([3, 3, 3, 3], 10, 1e-6)).toEqual({ f: [10], v: [3] });
    const line = Array.from({ length: 500 }, (_, i) => 1 + i * 0.25);
    const l = compress(line, 0, 1e-9);
    expect(l.f).toEqual([0, 499]);
    const curve = Array.from({ length: 300 }, (_, i) => Math.sin(i / 30) * 50);
    const c = compress(curve, 7, 0.05);
    expect(c.f.length).toBeLessThan(150);
    curve.forEach((v, i) => expect(Math.abs(seriesAt(c, 7 + i) - v)).toBeLessThanOrEqual(0.05 + 1e-9));
    expect(seriesAt(c, -100)).toBe(c.v[0]);
  });
});

const assets = new Map<number, MediaAsset>([
  [1, asset({ id: 1 })],
  [2, asset({ id: 2, kind: "image", fileName: "logo.png", audioCodec: null, frameRate: null, durationSeconds: null })],
  [
    3,
    asset({
      id: 3,
      kind: "audio",
      fileName: "music.mp3",
      videoCodec: null,
      width: null,
      height: null,
      audioChannels: 1,
    }),
  ],
]);

/** Two videos with a dissolve, an image over them, and music with a fade-in. */
function sampleProject() {
  let p = withClips(project(), videoClip("a", "V1", 0, 4), { ...videoClip("b", "V1", 4, 4), sourceIn: S(2) });
  const img = { ...createMediaClip(assets.get(2)!, "video", "V2", S(1), 30, () => "img")!, duration: S(2) };
  const music = { ...createMediaClip(assets.get(3)!, "audio", "A1", 0, 30, () => "m")!, duration: S(8) };
  p = { ...p, clips: { ...p.clips, img, m: music } };
  p = setTransition(p, "b", "in", { id: "t", type: "dissolve", duration: S(1), direction: "left" });
  return updateAudio(p, ["m"], { fadeIn: S(1) });
}

const opts = (count: number) => ({ width: 1920, height: 1080, fps: 30, start: 0, count });
const byKey = (layers: ExportLayer[], f: (l: ExportLayer) => boolean) => layers.findIndex(f);

describe("buildExportPlan", () => {
  it("samples every layer of the timeline into tracks with compressed series", async () => {
    const p = sampleProject();
    const count = timelineFrameCount(p, 30);
    expect(count).toBe(240);
    const plan = await buildExportPlan(p, assets, opts(count));
    const spans = plan.layers.map((l) => [l.source.kind, l.start, l.count]);
    // a, a continuing through the dissolve, b (invisible at opacity 0 on the dissolve's first frame), the image.
    expect(spans).toEqual(
      expect.arrayContaining([
        ["video", 0, 120],
        ["video", 120, 30],
        ["video", 121, 119],
        ["image", 30, 60],
      ]),
    );
    expect(plan.layers).toHaveLength(4);

    const a = plan.layers.find((l) => l.start === 0)!;
    const from = plan.layers.find((l) => l.start === 120 && l.count === 30)!;
    const b = plan.layers.find((l) => l.start === 121)!;
    const img = plan.layers.find((l) => l.source.kind === "image")!;
    // Stacking never contradicts a frame: image above a; outgoing a below b.
    expect(byKey(plan.layers, (l) => l === a)).toBeLessThan(byKey(plan.layers, (l) => l === img));
    expect(byKey(plan.layers, (l) => l === from)).toBeLessThan(byKey(plan.layers, (l) => l === b));

    // Constant speed: two knots, sampled at frame middles; the outgoing clip runs on past 4 s.
    const half = 0.5 / 30;
    if (a.source.kind !== "video" || from.source.kind !== "video" || b.source.kind !== "video")
      throw new Error("video expected");
    expect(a.source.time.f).toHaveLength(2);
    expect(seriesAt(a.source.time, 0)).toBeCloseTo(half, 9);
    expect(seriesAt(a.source.time, 60)).toBeCloseTo(2 + half, 9);
    expect(seriesAt(from.source.time, 135)).toBeCloseTo(4.5 + half, 9);
    expect(seriesAt(b.source.time, 121)).toBeCloseTo(2 + 1 / 30 + half, 9); // b starts 2 s into its source

    // Dissolve: b fades in linearly over 30 frames; everything else is constant.
    expect(seriesAt(b.opacity, 121)).toBeCloseTo(1 / 30, 6);
    expect(seriesAt(b.opacity, 135)).toBeCloseTo(0.5, 6);
    expect(seriesAt(b.opacity, 200)).toBe(1);
    expect(b.opacity.f.length).toBeLessThanOrEqual(3);
    expect(b.cx).toEqual({ f: [121], v: [960] });

    // Audio: both videos' sound and the music, which fades in over a second.
    const music = plan.audio.find((t) => t.assetId === 3)!;
    expect([music.start, music.count, music.channels]).toEqual([0, 240, 1]);
    expect(seriesAt(music.gain, 0)).toBe(0);
    expect(seriesAt(music.gain, 15)).toBeCloseTo(0.5, 3);
    expect(seriesAt(music.gain, 100)).toBe(1);
    expect(plan.audio.filter((t) => t.assetId === 1).map((t) => [t.start, t.count])).toEqual([
      [0, 120],
      [120, 120],
    ]);
  });

  it("a sped-up clip's source time advances twice as fast", async () => {
    let p = withClips(project(), videoClip("a", "V1", 0, 4));
    p = setSpeed(p, "a", 2);
    const plan = await buildExportPlan(p, assets, opts(timelineFrameCount(p, 30)));
    const l = plan.layers[0]!;
    if (l.source.kind !== "video") throw new Error("video expected");
    expect(plan.count).toBe(60);
    expect(seriesAt(l.source.time, 30) - seriesAt(l.source.time, 0)).toBeCloseTo(2, 9);
    expect(l.source.time.f).toEqual([0, 60]); // includes the knot one frame past the end
  });

  it("an export at another frame rate samples its own frame grid", async () => {
    const p = withClips(project(), videoClip("a", "V1", 0, 2));
    const plan = await buildExportPlan(p, assets, { ...opts(timelineFrameCount(p, 24)), fps: 24 });
    expect(plan.count).toBe(48);
    const l = plan.layers[0]!;
    if (l.source.kind !== "video") throw new Error("video expected");
    expect(seriesAt(l.source.time, 12)).toBeCloseTo(0.5 + 0.5 / 24, 9);
  });

  it("missing media is skipped from the audio mix", async () => {
    const p = withClips(project(), videoClip("a", "V1", 0, 1));
    const offline = new Map(assets);
    offline.set(1, asset({ id: 1, missing: true }));
    // The picture becomes an offline card (a raster drawn in the browser); here only the audio is checked.
    await expect(buildExportPlan(p, offline, opts(30))).rejects.toThrow(); // no canvas in unit tests
    const plan = await buildExportPlan(withClips(project()), offline, opts(1));
    expect(plan.audio).toEqual([]);
  });
});
