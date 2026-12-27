import { describe, expect, it } from "vitest";
import {
  addClipCommand,
  duplicateClipsCommand,
  moveClipsCommand,
  splitClipsCommand,
  updateTextCommand,
} from "../commands";
import { HISTORY_LIMIT, MERGE_WINDOW_MS, emptyHistory, executeCommand, redo, undo } from "../history";
import type { TextClip } from "../model";
import { createTextClip } from "../operations";
import { toDocument, parseProjectDocument } from "../serialize";
import { collectSnapPoints, nearestPoint, snapMoveDelta, snapValue } from "../snapping";
import { S, project, videoClip, withClips } from "./fixtures";

describe("undo / redo (command pattern)", () => {
  it("undoes and redoes a sequence of edits exactly", () => {
    let p = withClips(project(), videoClip("a", "V1", 0, 4));
    const original = p;
    let h = emptyHistory();
    ({ project: p, history: h } = executeCommand(p, h, moveClipsCommand(["a"], S(2), 0)));
    const afterMove = p;
    const split = splitClipsCommand(["a"], S(4));
    ({ project: p, history: h } = executeCommand(p, h, split));
    expect(split.created).toHaveLength(1);
    expect(Object.keys(p.clips)).toHaveLength(2);

    ({ project: p, history: h } = undo(p, h));
    expect(p).toBe(afterMove);
    ({ project: p, history: h } = undo(p, h));
    expect(p).toBe(original);
    expect(undo(p, h).changed).toBe(false);

    ({ project: p, history: h } = redo(p, h));
    expect(p).toBe(afterMove);
    ({ project: p, history: h } = redo(p, h));
    expect(Object.keys(p.clips)).toHaveLength(2);
  });

  it("does not record commands that change nothing", () => {
    const p = withClips(project(), videoClip("a", "V1", 0, 4));
    const r = executeCommand(p, emptyHistory(), moveClipsCommand(["a"], 0, 0));
    expect(r.changed).toBe(false);
    expect(r.history.past).toHaveLength(0);
  });

  it("a new edit clears the redo stack", () => {
    let p = withClips(project(), videoClip("a", "V1", 0, 4));
    let h = emptyHistory();
    ({ project: p, history: h } = executeCommand(p, h, moveClipsCommand(["a"], S(1), 0)));
    ({ project: p, history: h } = undo(p, h));
    ({ project: p, history: h } = executeCommand(p, h, duplicateClipsCommand(["a"])));
    expect(h.future).toHaveLength(0);
  });

  it("merges rapid text edits into one undo step", () => {
    const t = createTextClip("V1", 0, 30, () => "t");
    let p = withClips(project(), t);
    let h = emptyHistory();
    ({ project: p, history: h } = executeCommand(p, h, updateTextCommand("t", { content: "H" }), 1000));
    ({ project: p, history: h } = executeCommand(p, h, updateTextCommand("t", { content: "Hi" }), 1500));
    expect(h.past).toHaveLength(1);
    ({ project: p, history: h } = executeCommand(p, h, updateTextCommand("t", { content: "Hi!" }), 1500 + MERGE_WINDOW_MS + 1));
    expect(h.past).toHaveLength(2);
    ({ project: p } = undo(p, h));
    expect((p.clips.t as TextClip).text.content).toBe("Hi");
  });

  it("caps history length", () => {
    let p = withClips(project(), videoClip("a", "V1", 0, 1));
    let h = emptyHistory();
    for (let i = 0; i < HISTORY_LIMIT + 20; i++) {
      ({ project: p, history: h } = executeCommand(p, h, moveClipsCommand(["a"], S(1), 0)));
    }
    expect(h.past).toHaveLength(HISTORY_LIMIT);
  });

  it("addClip command is undoable", () => {
    const p0 = project();
    const r = executeCommand(p0, emptyHistory(), addClipCommand(videoClip("x", "V1", 0, 1)));
    expect(undo(r.project, r.history).project).toBe(p0);
  });
});

describe("snapping", () => {
  const p = withClips(project(), videoClip("a", "V1", 2, 3), videoClip("b", "V2", 10, 2));

  it("collects clip edges, playhead and zero, excluding dragged clips", () => {
    expect(collectSnapPoints(p, new Set(["b"]), S(7))).toEqual([0, S(2), S(5), S(7)]);
  });

  it("finds the nearest point within the threshold", () => {
    const pts = [0, 100, 200];
    expect(nearestPoint(pts, 108, 10)).toBe(100);
    expect(nearestPoint(pts, 150, 10)).toBeNull();
    expect(snapValue(pts, 195, 10)).toEqual({ value: 200, target: 200 });
  });

  it("snaps a move by whichever clip edge is closest", () => {
    const pts = collectSnapPoints(p, new Set(["b"]), null);
    // b ends at 12 s; moving -6.9 s puts its end at 5.1 s, near a's end (5 s).
    const r = snapMoveDelta([p.clips.b!], S(-6.9), pts, S(0.2));
    expect(r).toEqual({ value: S(-7), target: S(5) });
  });
});

describe("serialization", () => {
  it("round-trips a project through JSON", () => {
    const p = withClips(project(), videoClip("a", "V1", 0, 4), createTextClip("V2", S(1), 30, () => "t"));
    const parsed = parseProjectDocument(toDocument(p));
    expect(parsed).toEqual({ ok: true, project: p });
  });

  it("rejects malformed or inconsistent documents with a reason", () => {
    expect(parseProjectDocument("{not json").ok).toBe(false);
    expect(parseProjectDocument(JSON.stringify({ schemaVersion: 99 }))).toMatchObject({ ok: false });
    const p = withClips(project(), videoClip("a", "V1", 0, 4), videoClip("b", "V1", 2, 4)); // overlap
    const r = parseProjectDocument(toDocument(p));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("overlap");
    const bad = JSON.parse(toDocument(withClips(project(), videoClip("a", "V1", 0, 4))));
    bad.clips.a.start = 1.5;
    expect(parseProjectDocument(JSON.stringify(bad)).ok).toBe(false);
  });
});
