import { describe, expect, it } from "vitest";
import type { MediaClip, Project } from "../model";
import {
  addMarker,
  adjacentMarker,
  removeMarkers,
  setFrameRate,
  setReversed,
  setSpeed,
  splitClips,
  trimClip,
  updateMarker,
  validateProject,
} from "../operations";
import { parsePayload, remapAssets, toPayload } from "../serialize";
import { sourceOut, sourceRange, sourceTimeAt } from "../speed";
import { formatSrt, parseSrt } from "../srt";
import { parseTimecode } from "../time";
import { addCue, addSubtitleTrack, cuesOf, exportCues, importCues, setSubtitleStyle, updateCue } from "../subtitles";
import { S, expectValid, project, seqIds, videoClip, withClips } from "./fixtures";

describe("SRT", () => {
  const sample = [
    "\uFEFF1",
    "00:00:01,000 --> 00:00:03,500",
    "<i>Hello</i> there",
    "second line",
    "",
    "",
    "2",
    "00:00:04.2 --> 00:00:05,000 X1:10 X2:20",
    "{\\an8}Top",
    "",
    "garbage block",
    "",
    "3",
    "00:00:09,000 --> 00:00:08,000",
    "ends before it starts",
  ].join("\r\n");

  it("parses leniently and skips broken cues", () => {
    const r = parseSrt(sample);
    expect(r.cues).toEqual([
      { start: 1, end: 3.5, text: "Hello there\nsecond line" },
      { start: 4.2, end: 5, text: "Top" },
    ]);
    expect(r.skipped).toBe(2);
  });

  it("reads cues without blank lines between them", () => {
    const r = parseSrt("1\n00:00:00,000 --> 00:00:01,000\nA\n2\n00:00:01,000 --> 00:00:02,000\nB\n");
    expect(r.cues.map((c) => c.text)).toEqual(["A", "B"]);
  });

  it("round-trips", () => {
    const cues = [
      { start: 3723.004, end: 3724.5, text: "one\ntwo" },
      { start: 0.25, end: 1, text: "first" },
    ];
    const text = formatSrt(cues);
    expect(
      text.startsWith(
        "1\r\n00:00:00,250 --> 00:00:01,000\r\nfirst\r\n\r\n2\r\n01:02:03,004 --> 01:02:04,500\r\none\r\ntwo",
      ),
    ).toBe(true);
    expect(parseSrt(text).cues).toEqual([cues[1], cues[0]]);
  });
});

describe("subtitle tracks", () => {
  const withTrack = () => {
    const { project: p, trackId } = addSubtitleTrack(project(), seqIds("s"));
    return { p, trackId };
  };

  it("hold only text cues and stay on top", () => {
    const { p, trackId } = withTrack();
    expect(p.tracks[0]).toMatchObject({ id: trackId, kind: "video", subtitles: true });
    const bad = withClips(p, { ...videoClip("v", trackId, 0) });
    expect(validateProject(bad).some((e) => e.includes("subtitle track"))).toBe(true);
  });

  it("adds cues that fit between neighbours, and edits them", () => {
    const { p, trackId } = withTrack();
    const ids = seqIds("c");
    const a = addCue(p, trackId, S(1), "First", ids)!;
    const b = addCue(a.project, trackId, S(4), "Second", ids)!;
    // Inside an existing cue: nothing.
    expect(addCue(b.project, trackId, S(2.5), "x", ids)).toBeNull();
    // In a gap shorter than 2 s the cue is cut to the gap.
    const gap = addCue(b.project, trackId, S(3), "gap", ids)!;
    expect(gap.project.clips[gap.clipId]).toMatchObject({ start: S(3), duration: S(1) });
    let q = b.project;
    expect(q.clips[a.clipId]).toMatchObject({ start: S(1), duration: S(2) });
    expectValid(q);
    // Stretching the first cue past the second stops at it.
    q = updateCue(q, a.clipId, { end: S(10), text: "First!\nline 2" });
    expect(q.clips[a.clipId]).toMatchObject({ start: S(1), duration: S(3) });
    expect(cuesOf(q, trackId)[0]?.text.content).toBe("First!\nline 2");
    q = updateCue(q, b.clipId, { start: S(4.5), end: S(5.3) });
    expect(q.clips[b.clipId]).toMatchObject({ start: S(4.5), duration: S(0.8) });
    // Styling applies to every cue.
    q = setSubtitleStyle(q, trackId, { color: "#ffff00" }, 0.3);
    expect(cuesOf(q, trackId).every((c) => c.text.color === "#ffff00" && c.params.y?.value === 0.3)).toBe(true);
    expectValid(q);
  });

  it("imports SRT cues (overlaps pushed back) and exports them again", () => {
    const { p, trackId } = withTrack();
    const cues = [
      { start: 1, end: 2.5, text: "a" },
      { start: 2, end: 4, text: "b" }, // overlaps a
      { start: 10, end: 10.01, text: "c" }, // shorter than a frame
    ];
    const r = importCues(p, trackId, cues, "replace", seqIds("i"));
    expect(r.added).toBe(3);
    expectValid(r.project);
    const out = exportCues(r.project, trackId);
    expect(out[0]).toEqual({ start: 1, end: 2.5, text: "a" });
    expect(out[1]).toEqual({ start: 2.5, end: 4, text: "b" });
    expect(out[2]?.end).toBeCloseTo(10 + 1 / 30);
    // Replace again: the old cues go.
    const again = importCues(r.project, trackId, [{ start: 0, end: 1, text: "only" }], "replace", seqIds("j"));
    expect(cuesOf(again.project, trackId).map((c) => c.text.content)).toEqual(["only"]);
    // Append skips cues that collide with existing ones.
    const appended = importCues(
      r.project,
      trackId,
      [
        { start: 3, end: 3.5, text: "x" },
        { start: 20, end: 21, text: "y" },
      ],
      "append",
      seqIds("k"),
    );
    expect(appended.added).toBe(1);
  });
});

describe("markers", () => {
  it("add, move, rename, navigate and remove", () => {
    const ids = seqIds("m");
    let p = addMarker(project(), S(5) + 7, ids); // snapped to a frame
    p = addMarker(p, S(2), ids, "Intro");
    expect(addMarker(p, S(2), ids)).toBe(p); // one marker per frame
    expect(p.markers.map((m) => [m.time, m.label])).toEqual([
      [S(2), "Intro"],
      [S(5), "Marker 1"],
    ]);
    p = updateMarker(p, "m-1", { time: S(1), label: "Cold open", color: "#e5484d" });
    expect(p.markers[0]).toMatchObject({ id: "m-1", time: S(1), label: "Cold open", color: "#e5484d" });
    expect(adjacentMarker(p, S(1), 1)?.id).toBe("m-2");
    expect(adjacentMarker(p, S(1), -1)).toBeNull();
    expectValid(p);
    // Frame rate changes keep markers on the grid.
    const p24 = setFrameRate(updateMarker(p, "m-2", { time: S(2) + 20 }), 24);
    expectValid(p24);
    p = removeMarkers(p, ["m-1"]);
    expect(p.markers.map((m) => m.id)).toEqual(["m-2"]);
  });
});

describe("reverse", () => {
  const base = (): { p: Project; c: MediaClip } => {
    const c = { ...videoClip("c", "V1", 0, 4, 10), sourceIn: S(2) }; // source 2–6 s
    return { p: withClips(project(), c), c };
  };

  it("flips direction over the same source range", () => {
    const { p } = base();
    const r = setReversed(p, ["c"], true);
    const c = r.clips.c as MediaClip;
    expect(c).toMatchObject({ reversed: true, sourceIn: S(6), duration: S(4) });
    expect(sourceOut(c)).toBe(S(2));
    expect(sourceRange(c)).toEqual([S(2), S(6)]);
    expect(sourceTimeAt(c, S(1))).toBe(S(5));
    expectValid(r);
    // And back.
    const f = setReversed(r, ["c"], false).clips.c as MediaClip;
    expect(f).toMatchObject({ reversed: false, sourceIn: S(2) });
  });

  it("trims, splits and changes speed within the source", () => {
    const { p } = base();
    let r = setReversed(p, ["c"], true);
    // Extending the end plays further back, down to source 0 (2 more seconds).
    r = trimClip(r, "c", "end", S(20));
    expect(r.clips.c).toMatchObject({ duration: S(6) });
    // Extending the start plays later source, up to the end of the media (4 more seconds).
    r = trimClip(r, "c", "start", -S(20));
    expect(r.clips.c).toMatchObject({ start: 0, duration: S(6) }); // blocked by the timeline start
    expectValid(r);
    const split = splitClips(r, ["c"], S(2), seqIds("x")).project;
    const parts = Object.values(split.clips) as MediaClip[];
    expect(parts.map((x) => x.sourceIn).sort((a, b) => a - b)).toEqual([S(4), S(6)]);
    expectValid(split);
    // Double speed halves the length, same source span.
    const fast = setSpeed(r, "c", 2).clips.c as MediaClip;
    expect(fast.duration).toBe(S(3));
    expect(sourceOut(fast)).toBe(S(0));
    expectValid(setSpeed(r, "c", 2));
  });

  it("refuses reversed clips that run past the source start", () => {
    const { p } = base();
    const bad = { ...p, clips: { c: { ...(p.clips.c as MediaClip), reversed: true, sourceIn: S(1) } } };
    expect(validateProject(bad).some((e) => e.includes("reversed past the start"))).toBe(true);
  });
});

describe("payload", () => {
  it("round-trips the project with export settings, and upgrades bare projects", () => {
    const p = addMarker(withClips(project(), videoClip("c", "V1", 0)), S(1), seqIds("m"));
    const text = toPayload(p, { resolution: "720p" });
    const r = parsePayload(text);
    expect(r.ok && r.project).toEqual(p);
    expect(r.ok && r.exportSettings).toEqual({ resolution: "720p" });
    const bare = parsePayload(JSON.stringify({ ...p, schemaVersion: 2, markers: undefined }));
    expect(bare.ok && bare.project.markers).toEqual([]);
    expect(parsePayload("{").ok).toBe(false);
  });

  it("remaps asset ids from a project file", () => {
    const p = withClips(project(), videoClip("c", "V1", 0));
    const m = remapAssets(p, [{ from: 1, to: 42 }]);
    expect((m.clips.c as MediaClip).assetId).toBe(42);
    expect(remapAssets(p, [{ from: 1, to: 1 }])).toBe(p);
  });
});

describe("typed times", () => {
  it("reads timecode and seconds", () => {
    expect(parseTimecode("00:00:01:15", 30)).toBe(S(1.5));
    expect(parseTimecode("1:15.5", 30)).toBe(S(75.5));
    expect(parseTimecode("0:01:15,5", 30)).toBe(S(75.5));
    expect(parseTimecode("2.01", 30)).toBe(S(2)); // snapped to the frame grid
    expect(parseTimecode("00:00:01:30", 30)).toBeNull();
    expect(parseTimecode("abc", 30)).toBeNull();
    expect(parseTimecode("", 30)).toBeNull();
  });
});
