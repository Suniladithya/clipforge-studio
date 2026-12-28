/**
 * Effect registry: the single definition of every effect's parameters. The
 * inspector builds its controls from it, the evaluator reads defaults from it,
 * and both renderers consume the evaluated values (see src/render/plan.ts).
 */
import type { AnimatedValue, Effect, EffectType } from "@/timeline/model";
import type { ParamSpec } from "@/timeline/params";

export interface EffectSpec {
  label: string;
  description: string;
  params: Record<string, ParamSpec>;
}

const p = (label: string, def: number, min: number, max: number, step: number, scale = 1, unit = ""): ParamSpec => ({
  label,
  default: def,
  min,
  max,
  step,
  scale,
  unit,
});

export const EFFECTS: Record<EffectType, EffectSpec> = {
  blur: { label: "Blur", description: "Gaussian blur", params: { radius: p("Radius", 8, 0, 60, 0.5, 1, " px") } },
  sharpen: { label: "Sharpen", description: "Edge sharpening", params: { amount: p("Amount", 0.5, 0, 2, 0.01, 100, "%") } },
  grayscale: { label: "Grayscale", description: "Remove colour", params: { amount: p("Amount", 1, 0, 1, 0.01, 100, "%") } },
  sepia: { label: "Sepia", description: "Warm vintage tone", params: { amount: p("Amount", 1, 0, 1, 0.01, 100, "%") } },
  vignette: {
    label: "Vignette",
    description: "Darkened edges",
    params: { amount: p("Amount", 0.6, 0, 1, 0.01, 100, "%"), size: p("Size", 0.4, 0, 1, 0.01, 100, "%") },
  },
  glitch: { label: "Glitch", description: "Digital slice and colour-split distortion", params: { amount: p("Amount", 0.5, 0, 1, 0.01, 100, "%") } },
  zoom: {
    label: "Zoom",
    description: "Slow push-in (positive) or pull-out (negative) across the clip",
    params: { amount: p("Amount", 0.2, -0.5, 1, 0.01, 100, "%") },
  },
};

export function makeEffect(type: EffectType, id: string): Effect {
  const params: Record<string, AnimatedValue> = {};
  for (const [k, spec] of Object.entries(EFFECTS[type].params)) params[k] = { value: spec.default, keyframes: [] };
  return { id, type, enabled: true, params };
}

export function effectParamSpec(type: EffectType, param: string): ParamSpec | undefined {
  return EFFECTS[type].params[param];
}

export const clampEffectParam = (type: EffectType, param: string, v: number): number => {
  const s = effectParamSpec(type, param);
  return s ? Math.min(s.max, Math.max(s.min, v)) : v;
};
