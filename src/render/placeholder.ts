/**
 * The card drawn in place of media that can't be shown ("Media offline",
 * "Preparing preview…"). Shared by the preview and the export, so a missing
 * file looks the same in both.
 */

/** Draws a placeholder card 640 px wide at the given aspect ratio. */
export function drawPlaceholder(label: string, muted: boolean, aspect: number | null): HTMLCanvasElement {
  const w = 640;
  const h = Math.max(1, Math.round(aspect && Number.isFinite(aspect) && aspect > 0 ? w / aspect : (w * 9) / 16));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#16181d";
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = muted ? "#9aa0ab" : "#e5a54b";
    ctx.font = `500 ${Math.round(Math.min(w, h) / 12)}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, w / 2, h / 2);
  }
  return canvas;
}

export const OFFLINE_LABEL = "Media offline";
