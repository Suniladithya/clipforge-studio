import { memo, useEffect, useRef } from "react";
import { isTauri } from "@/lib/tauri/commands";
import { PEAKS_PER_SECOND, useWaveformStore } from "@/store/waveformStore";
import type { MediaAsset, MediaClip } from "@/timeline/model";
import { sourceTimeAt } from "@/timeline/speed";
import { TICKS_PER_SECOND } from "@/timeline/time";

/** Canvases wider than this are stretched (keeps memory bounded when zoomed in a lot). */
const MAX_CANVAS_PX = 8192;

interface WaveformProps {
  clip: MediaClip;
  asset: MediaAsset;
  /** CSS pixels. */
  width: number;
  height: number;
  dim: boolean;
}

/**
 * The clip's audio as peaks, following its source range, speed curve and
 * direction (a reversed clip shows its waveform mirrored). Scaled by the
 * clip volume, so quiet and loud clips look different.
 */
export const Waveform = memo(function Waveform({ clip, asset, width, height, dim }: WaveformProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const entry = useWaveformStore((s) => s.peaks.get(asset.id));
  const request = useWaveformStore((s) => s.request);
  const ready = asset.status === "ready";

  useEffect(() => {
    if (ready && isTauri() && entry === undefined) request(asset.id);
  }, [ready, entry, request, asset.id]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !(entry instanceof Uint8Array)) return;
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.max(1, Math.min(MAX_CANVAS_PX, Math.round(width * dpr)));
    const ch = Math.max(1, Math.round(height * dpr));
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, cw, ch);
    const gain = Math.min(2, Math.max(0, clip.params.volume?.value ?? 1));
    const peaks = entry;
    const mid = ch / 2;
    const at = (u: number) => (sourceTimeAt(clip, u) / TICKS_PER_SECOND) * PEAKS_PER_SECOND;
    ctx.fillStyle = dim ? "rgba(255,255,255,0.28)" : "rgba(255,255,255,0.7)";
    let prev = at(0);
    for (let x = 0; x < cw; x++) {
      const next = at(((x + 1) / cw) * clip.duration);
      let a = Math.floor(Math.min(prev, next));
      const b = Math.max(a + 1, Math.ceil(Math.max(prev, next)));
      prev = next;
      if (a >= peaks.length || b <= 0) continue;
      a = Math.max(0, a);
      let peak = 0;
      for (let i = a; i < Math.min(b, peaks.length); i++) peak = Math.max(peak, peaks[i] as number);
      const h = Math.min(1, (peak / 255) * gain) * (ch - 2);
      if (h < 0.5) continue;
      ctx.fillRect(x, mid - h / 2, 1, h);
    }
  }, [entry, clip, width, height, dim]);

  if (!(entry instanceof Uint8Array)) return null;
  return <canvas ref={ref} aria-hidden className="pointer-events-none absolute left-0" style={{ width, height }} />;
});
