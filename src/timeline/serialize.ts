/**
 * Project <-> JSON document. Documents come from disk, so parsing checks
 * every field instead of trusting the shape, and then checks the timeline
 * invariants. Any problem yields an error instead of a half-valid project.
 */
import {
  ASPECT_RATIOS,
  type AnimatedValue,
  type AudioSettings,
  type Clip,
  type ClipParam,
  type Crop,
  DIRECTIONS,
  EASINGS,
  EFFECT_TYPES,
  type Effect,
  FRAME_RATES,
  type FrameRate,
  type Keyframe,
  MARKER_COLORS,
  type Marker,
  PROJECT_SCHEMA_VERSION,
  type Project,
  TEXT_ANIMATIONS,
  type TextAnimation,
  type TextStyle,
  type Track,
  TRANSITION_TYPES,
  type Transition,
} from "./model";
import { DEFAULT_TEXT_STYLE, NO_CROP, validateProject } from "./operations";
import { CLIP_PARAMS } from "./params";

export function toDocument(project: Project): string {
  return JSON.stringify(project);
}

/**
 * What is saved for a project (working copy and project file): the timeline
 * plus its export settings. See docs/project-format.md.
 */
export function toPayload(project: Project, exportSettings: unknown): string {
  return JSON.stringify({ project, exportSettings });
}

export type PayloadResult = { ok: true; project: Project; exportSettings: unknown } | { ok: false; error: string };

/** Reads a payload, or a bare project document from before project files. */
export function parsePayload(json: string): PayloadResult {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  if (isObj(value) && isObj(value.project)) {
    const parsed = parseProjectDocument(JSON.stringify(value.project));
    return parsed.ok ? { ok: true, project: parsed.project, exportSettings: value.exportSettings ?? null } : parsed;
  }
  const parsed = parseProjectDocument(json);
  return parsed.ok ? { ok: true, project: parsed.project, exportSettings: null } : parsed;
}

/**
 * Points media clips at this machine's library ids (a project file's asset
 * ids are the ids of the machine that saved it).
 */
export function remapAssets(project: Project, map: readonly { from: number; to: number }[]): Project {
  if (map.length === 0 || map.every((m) => m.from === m.to)) return project;
  const to = new Map(map.map((m) => [m.from, m.to]));
  const clips: Record<string, Clip> = {};
  for (const [id, c] of Object.entries(project.clips)) {
    clips[id] = c.kind !== "text" && to.has(c.assetId) ? { ...c, assetId: to.get(c.assetId) as number } : c;
  }
  return { ...project, clips };
}

export type ParseResult = { ok: true; project: Project } | { ok: false; error: string };

class Invalid extends Error {}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
function obj(v: unknown, where: string): Obj {
  if (!isObj(v)) throw new Invalid(`${where}: expected an object`);
  return v;
}
function str(v: unknown, where: string): string {
  if (typeof v !== "string") throw new Invalid(`${where}: expected a string`);
  return v;
}
function bool(v: unknown, where: string): boolean {
  if (typeof v !== "boolean") throw new Invalid(`${where}: expected true/false`);
  return v;
}
function num(v: unknown, where: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Invalid(`${where}: expected a number`);
  return v;
}
function int(v: unknown, where: string): number {
  const n = num(v, where);
  if (!Number.isSafeInteger(n) || n < 0) throw new Invalid(`${where}: expected a non-negative integer`);
  return n;
}
function oneOf<T extends string | number>(v: unknown, options: readonly T[], where: string): T {
  if (!options.includes(v as T)) throw new Invalid(`${where}: unexpected value ${JSON.stringify(v)}`);
  return v as T;
}
function arr(v: unknown, where: string): unknown[] {
  if (!Array.isArray(v)) throw new Invalid(`${where}: expected a list`);
  return v;
}

function parseKeyframe(v: unknown, w: string): Keyframe {
  const o = obj(v, w);
  return { time: int(o.time, `${w}.time`), value: num(o.value, `${w}.value`), easing: oneOf(o.easing, EASINGS, `${w}.easing`) };
}

function parseAnimated(v: unknown, w: string): AnimatedValue {
  const o = obj(v, w);
  return {
    value: num(o.value, `${w}.value`),
    keyframes: arr(o.keyframes, `${w}.keyframes`).map((k, i) => parseKeyframe(k, `${w}.keyframes[${i}]`)),
  };
}

function parseEffect(v: unknown, w: string): Effect {
  const o = obj(v, w);
  const params: Effect["params"] = {};
  for (const [name, raw] of Object.entries(obj(o.params, `${w}.params`))) params[name] = parseAnimated(raw, `${w}.params.${name}`);
  return { id: str(o.id, `${w}.id`), type: oneOf(o.type, EFFECT_TYPES, `${w}.type`), enabled: bool(o.enabled, `${w}.enabled`), params };
}

function parseTransition(v: unknown, w: string): Transition | null {
  if (v === null) return null;
  const o = obj(v, w);
  return {
    id: str(o.id, `${w}.id`),
    type: oneOf(o.type, TRANSITION_TYPES, `${w}.type`),
    duration: int(o.duration, `${w}.duration`),
    direction: oneOf(o.direction, DIRECTIONS, `${w}.direction`),
  };
}

function parseParams(v: unknown, w: string): Partial<Record<ClipParam, AnimatedValue>> {
  const out: Partial<Record<ClipParam, AnimatedValue>> = {};
  for (const [name, raw] of Object.entries(obj(v, w))) {
    const key = oneOf(name, Object.keys(CLIP_PARAMS) as ClipParam[], `${w}.${name}`);
    out[key] = parseAnimated(raw, `${w}.${name}`);
  }
  return out;
}

function parseCrop(v: unknown, w: string): Crop {
  const o = obj(v, w);
  const f = (k: keyof Crop) => {
    const n = num(o[k], `${w}.${k}`);
    if (n < 0 || n > 0.95) throw new Invalid(`${w}.${k}: out of range`);
    return n;
  };
  return { left: f("left"), top: f("top"), right: f("right"), bottom: f("bottom") };
}

function parseAudio(v: unknown, w: string): AudioSettings {
  const o = obj(v, w);
  return { fadeIn: int(o.fadeIn, `${w}.fadeIn`), fadeOut: int(o.fadeOut, `${w}.fadeOut`), muted: bool(o.muted, `${w}.muted`) };
}

function parseTextAnim(v: unknown, w: string): TextAnimation {
  const o = obj(v, w);
  return { type: oneOf(o.type, TEXT_ANIMATIONS, `${w}.type`), duration: int(o.duration, `${w}.duration`) };
}

function parseText(v: unknown, w: string, version: number): TextStyle {
  const t = obj(v, w);
  const base = {
    content: str(t.content, `${w}.content`),
    fontSize: num(t.fontSize, `${w}.fontSize`),
    color: str(t.color, `${w}.color`),
    bold: bool(t.bold, `${w}.bold`),
  };
  if (version === 1) return { ...DEFAULT_TEXT_STYLE, ...base };
  return {
    ...base,
    fontFamily: str(t.fontFamily, `${w}.fontFamily`),
    italic: bool(t.italic, `${w}.italic`),
    align: oneOf(t.align, ["left", "center", "right"] as const, `${w}.align`),
    background: t.background === null ? null : str(t.background, `${w}.background`),
    outlineColor: str(t.outlineColor, `${w}.outlineColor`),
    outlineWidth: num(t.outlineWidth, `${w}.outlineWidth`),
    shadowColor: str(t.shadowColor, `${w}.shadowColor`),
    shadowBlur: num(t.shadowBlur, `${w}.shadowBlur`),
    shadowX: num(t.shadowX, `${w}.shadowX`),
    shadowY: num(t.shadowY, `${w}.shadowY`),
    animIn: parseTextAnim(t.animIn, `${w}.animIn`),
    animOut: parseTextAnim(t.animOut, `${w}.animOut`),
  };
}

function parseTrack(v: unknown, w: string): Track {
  const o = obj(v, w);
  return {
    id: str(o.id, `${w}.id`),
    kind: oneOf(o.kind, ["video", "audio"] as const, `${w}.kind`),
    name: str(o.name, `${w}.name`),
    height: int(o.height, `${w}.height`),
    muted: bool(o.muted, `${w}.muted`),
    locked: bool(o.locked, `${w}.locked`),
    hidden: bool(o.hidden, `${w}.hidden`),
    subtitles: o.subtitles === undefined ? false : bool(o.subtitles, `${w}.subtitles`),
  };
}

function parseMarker(v: unknown, w: string): Marker {
  const o = obj(v, w);
  return {
    id: str(o.id, `${w}.id`),
    time: int(o.time, `${w}.time`),
    label: str(o.label, `${w}.label`).slice(0, 200),
    color: oneOf(o.color, MARKER_COLORS, `${w}.color`),
  };
}

function parseClip(v: unknown, w: string, version: number): Clip {
  const o = obj(v, w);
  const v1 = version === 1;
  const base = {
    id: str(o.id, `${w}.id`),
    trackId: str(o.trackId, `${w}.trackId`),
    name: str(o.name, `${w}.name`),
    start: int(o.start, `${w}.start`),
    duration: int(o.duration, `${w}.duration`),
    // Version 1 had placeholder effect/transition types that the UI never created.
    params: v1 ? {} : parseParams(o.params, `${w}.params`),
    crop: v1 ? NO_CROP : parseCrop(o.crop, `${w}.crop`),
    flipH: v1 ? false : bool(o.flipH, `${w}.flipH`),
    flipV: v1 ? false : bool(o.flipV, `${w}.flipV`),
    effects: v1 ? [] : arr(o.effects, `${w}.effects`).map((e, i) => parseEffect(e, `${w}.effects[${i}]`)),
    transitionIn: v1 ? null : parseTransition(o.transitionIn, `${w}.transitionIn`),
    transitionOut: v1 ? null : parseTransition(o.transitionOut, `${w}.transitionOut`),
  };
  const kind = oneOf(o.kind, ["video", "audio", "image", "text"] as const, `${w}.kind`);
  if (kind === "text") return { ...base, kind, text: parseText(o.text, `${w}.text`, version) };
  return {
    ...base,
    kind,
    assetId: int(o.assetId, `${w}.assetId`),
    sourceIn: int(o.sourceIn, `${w}.sourceIn`),
    sourceDuration: o.sourceDuration === null ? null : int(o.sourceDuration, `${w}.sourceDuration`),
    audio: v1 ? { fadeIn: 0, fadeOut: 0, muted: false } : parseAudio(o.audio, `${w}.audio`),
    reversed: o.reversed === undefined ? false : bool(o.reversed, `${w}.reversed`),
  };
}

export function parseProjectDocument(json: string): ParseResult {
  try {
    const o = obj(JSON.parse(json), "project");
    const version = o.schemaVersion;
    // Older versions are upgraded: fields added since get their defaults.
    if (version !== 1 && version !== 2 && version !== PROJECT_SCHEMA_VERSION) {
      throw new Invalid(`unsupported project version ${JSON.stringify(version)}`);
    }
    const settings = obj(o.settings, "settings");
    const clips: Record<string, Clip> = {};
    for (const [key, raw] of Object.entries(obj(o.clips, "clips"))) clips[key] = parseClip(raw, `clips.${key}`, version);
    const project: Project = {
      schemaVersion: PROJECT_SCHEMA_VERSION,
      name: str(o.name, "name"),
      settings: {
        aspectRatio: oneOf(settings.aspectRatio, ASPECT_RATIOS, "settings.aspectRatio"),
        frameRate: oneOf(settings.frameRate, FRAME_RATES, "settings.frameRate") as FrameRate,
      },
      tracks: arr(o.tracks, "tracks").map((t, i) => parseTrack(t, `tracks[${i}]`)),
      clips,
      markers: o.markers === undefined ? [] : arr(o.markers, "markers").map((m, i) => parseMarker(m, `markers[${i}]`)),
    };
    const problems = validateProject(project);
    if (problems.length > 0) throw new Invalid(`inconsistent timeline: ${problems.slice(0, 3).join("; ")}`);
    return { ok: true, project };
  } catch (e) {
    if (e instanceof Invalid || e instanceof SyntaxError) return { ok: false, error: e.message };
    throw e;
  }
}
