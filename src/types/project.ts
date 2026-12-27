/**
 * Project types live in the timeline model (src/timeline/model.ts); this
 * module re-exports the ones UI code commonly needs.
 */
import type { AspectRatio } from "@/timeline/model";

export {
  ASPECT_RATIOS,
  FRAME_RATES,
  type AspectRatio,
  type Clip,
  type FrameRate,
  type Project,
  type Track,
  type TrackKind,
} from "@/timeline/model";

/** Output resolution for an aspect ratio, based on a 1080p short side. */
export function resolutionFor(ratio: AspectRatio): { width: number; height: number } {
  switch (ratio) {
    case "16:9":
      return { width: 1920, height: 1080 };
    case "9:16":
      return { width: 1080, height: 1920 };
    case "1:1":
      return { width: 1080, height: 1080 };
    case "4:5":
      return { width: 1080, height: 1350 };
    case "21:9":
      return { width: 2560, height: 1080 };
  }
}
