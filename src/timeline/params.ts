/**
 * Built-in clip parameters: defaults, limits and display metadata. One table
 * shared by the operations (clamping), the inspector (sliders) and both
 * renderers (defaults for missing values).
 */
import type { ClipParam } from "./model";

export interface ParamSpec {
  label: string;
  default: number;
  min: number;
  max: number;
  step: number;
  /** Display: value * scale, with unit suffix. */
  scale: number;
  unit: string;
}

export const CLIP_PARAMS: Record<ClipParam, ParamSpec> = {
  x: { label: "Position X", default: 0, min: -2, max: 2, step: 0.001, scale: 100, unit: "%" },
  y: { label: "Position Y", default: 0, min: -2, max: 2, step: 0.001, scale: 100, unit: "%" },
  scale: { label: "Scale", default: 1, min: 0.05, max: 5, step: 0.01, scale: 100, unit: "%" },
  rotation: { label: "Rotation", default: 0, min: -360, max: 360, step: 0.5, scale: 1, unit: "°" },
  opacity: { label: "Opacity", default: 1, min: 0, max: 1, step: 0.01, scale: 100, unit: "%" },
  brightness: { label: "Brightness", default: 0, min: -1, max: 1, step: 0.01, scale: 100, unit: "" },
  contrast: { label: "Contrast", default: 0, min: -1, max: 1, step: 0.01, scale: 100, unit: "" },
  saturation: { label: "Saturation", default: 0, min: -1, max: 1, step: 0.01, scale: 100, unit: "" },
  temperature: { label: "Temperature", default: 0, min: -1, max: 1, step: 0.01, scale: 100, unit: "" },
  tint: { label: "Tint", default: 0, min: -1, max: 1, step: 0.01, scale: 100, unit: "" },
  exposure: { label: "Exposure", default: 0, min: -2, max: 2, step: 0.01, scale: 1, unit: " EV" },
  volume: { label: "Volume", default: 1, min: 0, max: 2, step: 0.01, scale: 100, unit: "%" },
  speed: { label: "Speed", default: 1, min: 0.1, max: 4, step: 0.05, scale: 1, unit: "×" },
};

export const clampParam = (param: ClipParam, v: number): number => {
  const s = CLIP_PARAMS[param];
  return Math.min(s.max, Math.max(s.min, v));
};

/** Parameters that may be keyframed in the keyframe editor (speed ramps have their own control). */
export const ANIMATABLE_PARAMS: readonly ClipParam[] = [
  "x",
  "y",
  "scale",
  "rotation",
  "opacity",
  "brightness",
  "contrast",
  "saturation",
  "temperature",
  "tint",
  "exposure",
  "volume",
];
