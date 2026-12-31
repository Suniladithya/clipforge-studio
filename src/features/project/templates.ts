/**
 * Project templates: built-in starting points (settings and tracks) and the
 * user's own, saved from a project without its media.
 */
import type { AspectRatio, FrameRate, Project } from "@/timeline/model";
import { addTrack, createProject } from "@/timeline/operations";
import { toPayload } from "@/timeline/serialize";
import { addSubtitleTrack } from "@/timeline/subtitles";

export interface BuiltInTemplate {
  id: string;
  name: string;
  description: string;
  aspectRatio: AspectRatio;
  frameRate: FrameRate;
  extra?: "subtitles" | "podcast";
}

export const BUILT_IN_TEMPLATES: readonly BuiltInTemplate[] = [
  {
    id: "landscape-30",
    name: "Landscape video",
    description: "16:9 · 30 fps · YouTube, presentations",
    aspectRatio: "16:9",
    frameRate: 30,
  },
  {
    id: "landscape-60",
    name: "Landscape 60 fps",
    description: "16:9 · 60 fps · gameplay, sports",
    aspectRatio: "16:9",
    frameRate: 60,
  },
  {
    id: "vertical",
    name: "Vertical short",
    description: "9:16 · 30 fps · Shorts, Reels, TikTok",
    aspectRatio: "9:16",
    frameRate: 30,
  },
  { id: "square", name: "Square post", description: "1:1 · 30 fps · social feeds", aspectRatio: "1:1", frameRate: 30 },
  {
    id: "portrait",
    name: "Portrait post",
    description: "4:5 · 30 fps · social feeds",
    aspectRatio: "4:5",
    frameRate: 30,
  },
  { id: "cinematic", name: "Cinematic", description: "21:9 · 24 fps · film look", aspectRatio: "21:9", frameRate: 24 },
  {
    id: "pal",
    name: "Broadcast 25 fps",
    description: "16:9 · 25 fps · PAL regions",
    aspectRatio: "16:9",
    frameRate: 25,
  },
  {
    id: "subtitled",
    name: "Subtitled video",
    description: "16:9 · 30 fps · with a subtitle track",
    aspectRatio: "16:9",
    frameRate: 30,
    extra: "subtitles",
  },
  {
    id: "podcast",
    name: "Podcast / interview",
    description: "16:9 · 30 fps · two video, three audio tracks",
    aspectRatio: "16:9",
    frameRate: 30,
    extra: "podcast",
  },
];

export function builtInProject(t: BuiltInTemplate): Project {
  let p = createProject("Untitled Project", { aspectRatio: t.aspectRatio, frameRate: t.frameRate });
  if (t.extra === "subtitles") p = addSubtitleTrack(p).project;
  if (t.extra === "podcast") {
    p = addTrack(p, "video").project;
    p = addTrack(addTrack(p, "audio").project, "audio").project;
  }
  return p;
}

/**
 * A project without its media (clips that use imported files), named
 * "Untitled Project": what a user template stores. Text, subtitles, markers,
 * tracks and settings are kept.
 */
export function templateFrom(project: Project, exportSettings: unknown): string {
  const clips = Object.fromEntries(Object.entries(project.clips).filter(([, c]) => c.kind === "text"));
  return toPayload({ ...project, name: "Untitled Project", clips }, exportSettings);
}
