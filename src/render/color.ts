/**
 * The colour pipeline, defined once. Both renderers implement exactly these
 * two stages (in this order, clamping to 0..1 after each):
 *
 *   stage 1 (per channel):  v' = clamp((v · gain_c − 0.5) · k + 0.5 + b)
 *   stage 2 (3×3 matrix):   rgb' = clamp(M · rgb)
 *
 * gain = 2^exposure × temperature/tint channel gains, k = 1 + contrast,
 * b = 0.4 × brightness, M = colour effects (in list order) ∘ saturation.
 * Preview: GLSL (src/render/webgl.ts). Final: FFmpeg lutrgb + colorchannelmixer.
 */

export type Mat3 = [number, number, number, number, number, number, number, number, number];

export interface ColorOps {
  gain: [number, number, number];
  contrast: number;
  brightness: number;
  matrix: Mat3;
}

export const IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
/** Rec. 709 luma weights. */
const LUMA = [0.2126, 0.7152, 0.0722] as const;
const SEPIA: Mat3 = [0.393, 0.769, 0.189, 0.349, 0.686, 0.168, 0.272, 0.534, 0.131];

export function mul(a: Mat3, b: Mat3): Mat3 {
  const out = new Array<number>(9);
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++) out[r * 3 + c] = a[r * 3]! * b[c]! + a[r * 3 + 1]! * b[3 + c]! + a[r * 3 + 2]! * b[6 + c]!;
  return out as Mat3;
}

const mix = (a: Mat3, b: Mat3, t: number): Mat3 => a.map((v, i) => v + (b[i]! - v) * t) as Mat3;
const LUMA_MAT: Mat3 = [...LUMA, ...LUMA, ...LUMA] as Mat3;

export function saturationMatrix(s: number): Mat3 {
  // s = 1 + saturation; 0 = grey, 1 = unchanged, 2 = double.
  return mix(LUMA_MAT, IDENTITY, s);
}
export const grayscaleMatrix = (amount: number): Mat3 => mix(IDENTITY, LUMA_MAT, amount);
export const sepiaMatrix = (amount: number): Mat3 => mix(IDENTITY, SEPIA, amount);

export interface Adjustments {
  brightness: number;
  contrast: number;
  saturation: number;
  temperature: number;
  tint: number;
  exposure: number;
}

/** `colorEffects` are matrices of grayscale/sepia effects, applied after saturation in list order. */
export function colorOps(a: Adjustments, colorEffects: Mat3[]): ColorOps {
  const e = 2 ** a.exposure;
  const gain: [number, number, number] = [
    e * (1 + 0.25 * a.temperature) * (1 + 0.1 * a.tint),
    e * (1 - 0.2 * a.tint),
    e * (1 - 0.25 * a.temperature) * (1 + 0.1 * a.tint),
  ];
  let matrix = saturationMatrix(1 + a.saturation);
  for (const m of colorEffects) matrix = mul(m, matrix);
  return { gain, contrast: 1 + a.contrast, brightness: 0.4 * a.brightness, matrix };
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Reference implementation (0..1 floats), used by tests to predict rendered pixels. */
export function applyColor(ops: ColorOps, rgb: [number, number, number]): [number, number, number] {
  const s1 = rgb.map((v, i) => clamp01((v * ops.gain[i]! - 0.5) * ops.contrast + 0.5 + ops.brightness)) as [number, number, number];
  const m = ops.matrix;
  return [
    clamp01(m[0] * s1[0] + m[1] * s1[1] + m[2] * s1[2]),
    clamp01(m[3] * s1[0] + m[4] * s1[1] + m[5] * s1[2]),
    clamp01(m[6] * s1[0] + m[7] * s1[1] + m[8] * s1[2]),
  ];
}

export const isIdentityColor = (ops: ColorOps): boolean =>
  ops.gain.every((g) => g === 1) && ops.contrast === 1 && ops.brightness === 0 && ops.matrix.every((v, i) => v === IDENTITY[i]);
