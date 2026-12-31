import { expect } from "vitest";
import type { MediaAsset } from "@/types/media";
import type { Clip, MediaClip, Project } from "../model";
import { createMediaClip, createProject, validateProject } from "../operations";
import { secondsToTicks } from "../time";

/** Deterministic ids: id-1, id-2, ... */
export function seqIds(prefix = "id") {
  let n = 0;
  return () => `${prefix}-${++n}`;
}

export const S = (seconds: number) => secondsToTicks(seconds);

export function asset(overrides: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id: 1,
    projectId: 1,
    filePath: "C:\\media\\clip.mp4",
    fileName: "clip.mp4",
    kind: "video",
    status: "ready",
    error: null,
    fileSize: 1000,
    durationSeconds: 10,
    width: 1920,
    height: 1080,
    frameRate: 30,
    videoCodec: "h264",
    audioCodec: "aac",
    audioChannels: 2,
    sampleRate: 48000,
    thumbnailPath: null,
    importedAt: "2026-01-01T00:00:00Z",
    missing: false,
    proxyStatus: "ready",
    proxyPath: null,
    proxyError: null,
    reverseStatus: "none",
    reversePath: null,
    reverseSpan: null,
    reverseError: null,
    ...overrides,
  };
}

/** 30 fps project (1 frame = 20 ticks) with tracks V2, V1, A1. */
export function project(): Project {
  const ids = seqIds("t");
  const p = createProject("Test", { aspectRatio: "16:9", frameRate: 30 }, ids);
  // createProject makes [V1, A1]; add a second video track on top.
  return {
    ...p,
    tracks: [{ ...p.tracks[0]!, id: "V2", name: "Video 2" }, { ...p.tracks[0]!, id: "V1" }, { ...p.tracks[1]!, id: "A1" }],
  };
}

/** A 10 s video clip (source 0–10 s) placed on a track. */
export function videoClip(id: string, trackId: string, startSec: number, durationSec = 10, sourceSec = 10): MediaClip {
  const c = createMediaClip(asset({ durationSeconds: sourceSec }), "video", trackId, S(startSec), 30, () => id)!;
  return { ...c, duration: S(durationSec) };
}

export function withClips(p: Project, ...clips: Clip[]): Project {
  return { ...p, clips: Object.fromEntries(clips.map((c) => [c.id, c])) };
}

export function expectValid(p: Project) {
  expect(validateProject(p)).toEqual([]);
}
