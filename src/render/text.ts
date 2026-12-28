/**
 * Text rasteriser. Draws a text clip's block (background, shadow, outline,
 * fill, alignment) onto a transparent 2D canvas. The preview uploads the
 * canvas as a texture; the final renderer receives the same pixels as a PNG,
 * so text looks identical in both.
 *
 * Sizes are relative to a 1080 px short side (`scale` = short side / 1080).
 */
import type { TextStyle } from "@/timeline/model";

const LINE_HEIGHT = 1.25;

function font(style: TextStyle, size: number): string {
  // Quote the family; fall back to the system UI font if it isn't installed.
  const family = style.fontFamily.replace(/["\\]/g, "");
  return `${style.italic ? "italic " : ""}${style.bold ? 700 : 400} ${size}px "${family}", "Segoe UI", system-ui, sans-serif`;
}

interface Layout {
  lines: string[];
  size: number;
  pad: number;
  margin: number;
  blockW: number;
  blockH: number;
}

let measureCtx: CanvasRenderingContext2D | null = null;

function layout(style: TextStyle, visibleChars: number, scale: number): Layout {
  measureCtx ??= document.createElement("canvas").getContext("2d");
  const ctx = measureCtx as CanvasRenderingContext2D;
  const size = Math.max(1, style.fontSize * scale);
  ctx.font = font(style, size);
  const text = [...style.content].slice(0, Math.max(0, visibleChars)).join("");
  // Lay out all lines of the full text so typewriter keeps the final position.
  const allLines = style.content.split("\n");
  const lines = text.split("\n");
  const fullWidths = allLines.map((l) => ctx.measureText(l).width);
  const pad = style.background ? size * 0.3 : 0;
  const outline = style.outlineWidth * scale;
  const shadow = style.shadowColor.length > 0 && !isTransparent(style.shadowColor)
    ? Math.max(Math.abs(style.shadowX), Math.abs(style.shadowY)) * scale + style.shadowBlur * scale * 1.5
    : 0;
  const margin = Math.ceil(outline + shadow + 2);
  const blockW = Math.max(1, ...fullWidths) + pad * 2;
  const blockH = allLines.length * size * LINE_HEIGHT + pad * 2;
  return { lines, size, pad, margin, blockW, blockH };
}

function isTransparent(color: string): boolean {
  return /^#[0-9a-f]{6}00$/i.test(color) || /^#[0-9a-f]{3}0$/i.test(color);
}

/** Raster size (block plus a symmetric margin for outline and shadow), in output pixels. */
export function measureText(style: TextStyle, visibleChars: number, scale: number): { width: number; height: number } {
  const l = layout(style, visibleChars, scale);
  return { width: Math.ceil(l.blockW) + 2 * l.margin, height: Math.ceil(l.blockH) + 2 * l.margin };
}

/** Draws the text block into `canvas` (resized to the raster size). */
export function rasterizeText(canvas: HTMLCanvasElement | OffscreenCanvas, style: TextStyle, visibleChars: number, scale: number): void {
  const l = layout(style, visibleChars, scale);
  const W = Math.ceil(l.blockW) + 2 * l.margin;
  const H = Math.ceil(l.blockH) + 2 * l.margin;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D | null;
  if (!ctx) return;
  ctx.clearRect(0, 0, W, H);
  const x0 = l.margin;
  const y0 = l.margin;
  if (style.background) {
    ctx.fillStyle = style.background;
    const r = l.size * 0.15;
    ctx.beginPath();
    ctx.roundRect(x0, y0, Math.ceil(l.blockW), Math.ceil(l.blockH), r);
    ctx.fill();
  }
  if (l.lines.every((s) => s.length === 0)) return;
  ctx.font = font(style, l.size);
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.lineJoin = "round";
  const inner = l.blockW - l.pad * 2;
  const fullLines = style.content.split("\n");
  const xFor = (i: number) => {
    // Typewriter: position by the full line's width so text doesn't shift as it appears.
    const full = ctx.measureText(fullLines[i] ?? "").width;
    const left = style.align === "left" ? 0 : style.align === "right" ? inner - full : (inner - full) / 2;
    return x0 + l.pad + left;
  };
  const yFor = (i: number) => y0 + l.pad + (i + 0.5) * l.size * LINE_HEIGHT;

  const shadowOn = !isTransparent(style.shadowColor);
  const outline = style.outlineWidth * scale;
  // Shadow pass (once, under everything).
  if (shadowOn) {
    ctx.save();
    ctx.shadowColor = style.shadowColor;
    ctx.shadowBlur = style.shadowBlur * scale;
    ctx.shadowOffsetX = style.shadowX * scale;
    ctx.shadowOffsetY = style.shadowY * scale;
    ctx.fillStyle = style.color;
    ctx.strokeStyle = style.outlineColor;
    ctx.lineWidth = outline * 2;
    l.lines.forEach((line, i) => {
      if (outline > 0) ctx.strokeText(line, xFor(i), yFor(i));
      else ctx.fillText(line, xFor(i), yFor(i));
    });
    ctx.restore();
  }
  if (outline > 0) {
    ctx.strokeStyle = style.outlineColor;
    ctx.lineWidth = outline * 2;
    l.lines.forEach((line, i) => ctx.strokeText(line, xFor(i), yFor(i)));
  }
  ctx.fillStyle = style.color;
  l.lines.forEach((line, i) => ctx.fillText(line, xFor(i), yFor(i)));
}

/** System font families offered in the inspector (installed on every Windows 10/11 machine). */
export const SYSTEM_FONTS = [
  "Segoe UI",
  "Arial",
  "Arial Black",
  "Bahnschrift",
  "Calibri",
  "Cambria",
  "Candara",
  "Comic Sans MS",
  "Consolas",
  "Constantia",
  "Corbel",
  "Courier New",
  "Georgia",
  "Impact",
  "Segoe Print",
  "Segoe Script",
  "Tahoma",
  "Times New Roman",
  "Trebuchet MS",
  "Verdana",
] as const;
