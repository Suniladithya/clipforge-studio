/**
 * Project <-> JSON document. Documents come from disk, so parsing checks
 * every field instead of trusting the shape, and then checks the timeline
 * invariants. Any problem yields an error instead of a half-valid project.
 */
import {
  ASPECT_RATIOS,
  type Clip,
  type Effect,
  type EffectType,
  type EasingCurve,
  FRAME_RATES,
  type FrameRate,
  type Keyframe,
  PROJECT_SCHEMA_VERSION,
  type Project,
  type Track,
  type Transition,
  type TransitionType,
} from "./model";
import { validateProject } from "./operations";

export function toDocument(project: Project): string {
  return JSON.stringify(project);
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

const EFFECT_TYPES: readonly EffectType[] = ["opacity", "volume", "brightness", "contrast", "saturation", "blur", "speed"];
const EASINGS: readonly EasingCurve[] = ["linear", "hold", "easeIn", "easeOut", "easeInOut"];
const TRANSITIONS: readonly TransitionType[] = ["crossfade", "dipToBlack", "wipeLeft", "slideLeft"];

function parseKeyframe(v: unknown, w: string): Keyframe {
  const o = obj(v, w);
  return { time: int(o.time, `${w}.time`), value: num(o.value, `${w}.value`), easing: oneOf(o.easing, EASINGS, `${w}.easing`) };
}

function parseEffect(v: unknown, w: string): Effect {
  const o = obj(v, w);
  const params: Effect["params"] = {};
  for (const [name, raw] of Object.entries(obj(o.params, `${w}.params`))) {
    const p = obj(raw, `${w}.params.${name}`);
    params[name] = {
      value: num(p.value, `${w}.params.${name}.value`),
      keyframes: arr(p.keyframes, `${w}.params.${name}.keyframes`).map((k, i) => parseKeyframe(k, `${w}.params.${name}.keyframes[${i}]`)),
    };
  }
  return { id: str(o.id, `${w}.id`), type: oneOf(o.type, EFFECT_TYPES, `${w}.type`), enabled: bool(o.enabled, `${w}.enabled`), params };
}

function parseTransition(v: unknown, w: string): Transition | null {
  if (v === null) return null;
  const o = obj(v, w);
  return { id: str(o.id, `${w}.id`), type: oneOf(o.type, TRANSITIONS, `${w}.type`), duration: int(o.duration, `${w}.duration`) };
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
  };
}

function parseClip(v: unknown, w: string): Clip {
  const o = obj(v, w);
  const base = {
    id: str(o.id, `${w}.id`),
    trackId: str(o.trackId, `${w}.trackId`),
    name: str(o.name, `${w}.name`),
    start: int(o.start, `${w}.start`),
    duration: int(o.duration, `${w}.duration`),
    effects: arr(o.effects, `${w}.effects`).map((e, i) => parseEffect(e, `${w}.effects[${i}]`)),
    transitionIn: parseTransition(o.transitionIn, `${w}.transitionIn`),
    transitionOut: parseTransition(o.transitionOut, `${w}.transitionOut`),
  };
  const kind = oneOf(o.kind, ["video", "audio", "image", "text"] as const, `${w}.kind`);
  if (kind === "text") {
    const t = obj(o.text, `${w}.text`);
    return {
      ...base,
      kind,
      text: {
        content: str(t.content, `${w}.text.content`),
        fontSize: num(t.fontSize, `${w}.text.fontSize`),
        color: str(t.color, `${w}.text.color`),
        bold: bool(t.bold, `${w}.text.bold`),
      },
    };
  }
  return {
    ...base,
    kind,
    assetId: int(o.assetId, `${w}.assetId`),
    sourceIn: int(o.sourceIn, `${w}.sourceIn`),
    sourceDuration: o.sourceDuration === null ? null : int(o.sourceDuration, `${w}.sourceDuration`),
  };
}

export function parseProjectDocument(json: string): ParseResult {
  try {
    const o = obj(JSON.parse(json), "project");
    if (o.schemaVersion !== PROJECT_SCHEMA_VERSION) {
      throw new Invalid(`unsupported project version ${JSON.stringify(o.schemaVersion)}`);
    }
    const settings = obj(o.settings, "settings");
    const clips: Record<string, Clip> = {};
    for (const [key, raw] of Object.entries(obj(o.clips, "clips"))) clips[key] = parseClip(raw, `clips.${key}`);
    const project: Project = {
      schemaVersion: PROJECT_SCHEMA_VERSION,
      name: str(o.name, "name"),
      settings: {
        aspectRatio: oneOf(settings.aspectRatio, ASPECT_RATIOS, "settings.aspectRatio"),
        frameRate: oneOf(settings.frameRate, FRAME_RATES, "settings.frameRate") as FrameRate,
      },
      tracks: arr(o.tracks, "tracks").map((t, i) => parseTrack(t, `tracks[${i}]`)),
      clips,
    };
    const problems = validateProject(project);
    if (problems.length > 0) throw new Invalid(`inconsistent timeline: ${problems.slice(0, 3).join("; ")}`);
    return { ok: true, project };
  } catch (e) {
    if (e instanceof Invalid || e instanceof SyntaxError) return { ok: false, error: e.message };
    throw e;
  }
}
