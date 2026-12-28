/**
 * Final-render requests. The frame is evaluated by the same code as the
 * preview (evaluateFrame), at full output resolution, and sent to the Rust
 * renderer, which builds the FFmpeg graph from the original media. Text is
 * rasterised here, by the preview's rasteriser, and sent as PNG bytes.
 */
import type { MediaAsset } from "@/types/media";
import type { Project } from "@/timeline/model";
import { ticksPerFrame, TICKS_PER_SECOND } from "@/timeline/time";
import { resolutionFor } from "@/types/project";
import type { ColorOps } from "./color";
import { evaluateFrame } from "./evaluate";
import { type LayerPlan, type Rect01, sourceFrameMiddle } from "./plan";
import { measureText, rasterizeText } from "./text";

export type RenderSource = { kind: "video"; assetId: number; time: number } | { kind: "image"; assetId: number } | { kind: "raster"; png: number[] };

export interface RenderLayer {
  source: RenderSource;
  crop: LayerPlan["crop"];
  flipH: boolean;
  flipV: boolean;
  cx: number;
  cy: number;
  width: number;
  height: number;
  rotation: number;
  opacity: number;
  color: ColorOps;
  sharpen: number;
  blur: number;
  vignette: { amount: number; size: number };
  glitch: { bands: number[]; split: number } | null;
  visible: Rect01;
}

export interface RenderFrameRequest {
  width: number;
  height: number;
  layers: RenderLayer[];
}

async function pngBytes(canvas: HTMLCanvasElement): Promise<number[]> {
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
  if (!blob) throw new Error("Could not encode text");
  return Array.from(new Uint8Array(await blob.arrayBuffer()));
}

/**
 * Builds the request for timeline time `t`. Like the paused preview, video is
 * sampled half a frame into the timeline frame. `size` overrides the output
 * size (used to compare with the preview at its resolution).
 */
export async function buildRenderRequest(
  project: Project,
  t: number,
  assets: ReadonlyMap<number, MediaAsset>,
  size?: { width: number; height: number },
): Promise<RenderFrameRequest> {
  const out = size ?? resolutionFor(project.settings.aspectRatio);
  const plan = evaluateFrame(project, t, {
    width: out.width,
    height: out.height,
    assetSize: (id) => {
      const a = assets.get(id);
      return a?.width && a.height ? { width: a.width, height: a.height } : null;
    },
    textSize: measureText,
  });
  const half = ticksPerFrame(project.settings.frameRate) / 2 / TICKS_PER_SECOND;
  const unit = Math.min(out.width, out.height) / 1080;
  const layers: RenderLayer[] = [];
  for (const l of plan.layers) {
    let source: RenderSource;
    if (l.source.kind === "text") {
      const canvas = document.createElement("canvas");
      rasterizeText(canvas, l.source.style, l.source.visibleChars, unit);
      if (canvas.width < 1 || canvas.height < 1) continue;
      source = { kind: "raster", png: await pngBytes(canvas) };
    } else if (l.source.kind === "video") {
      source = { kind: "video", assetId: l.source.assetId, time: sourceFrameMiddle(l.source.time + half, assets.get(l.source.assetId)?.frameRate) };
    } else {
      source = { kind: "image", assetId: l.source.assetId };
    }
    const { key: _key, clipId: _clip, source: _src, ...rest } = l;
    layers.push({ ...rest, source });
  }
  return { width: out.width, height: out.height, layers };
}
