export type AspectRatio = "16:9" | "9:16" | "1:1" | "4:5" | "21:9";

export const ASPECT_RATIOS: readonly AspectRatio[] = ["16:9", "9:16", "1:1", "4:5", "21:9"];

export type FrameRate = 24 | 25 | 30 | 50 | 60;

export const FRAME_RATES: readonly FrameRate[] = [24, 25, 30, 50, 60];

export type TrackKind = "video" | "audio";

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  muted: boolean;
  locked: boolean;
  hidden: boolean;
}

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
