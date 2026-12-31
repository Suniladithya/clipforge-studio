/**
 * Audio waveforms for timeline clips: fetched from the backend on first
 * use (it decodes and caches them), one asset at a time.
 */
import { create } from "zustand";
import { mediaWaveform } from "@/lib/tauri/commands";

/** Peaks per second of source (see src-tauri/src/services/waveform.rs). */
export const PEAKS_PER_SECOND = 100;

type Entry = Uint8Array | "loading" | "error";

interface WaveformState {
  peaks: ReadonlyMap<number, Entry>;
  request: (assetId: number) => void;
  /** Drops a waveform (e.g. after the file was relinked). */
  forget: (assetId: number) => void;
  /** Drops waveforms of assets not in `ids` (another project was opened). */
  retain: (ids: ReadonlySet<number>) => void;
}

const queue: number[] = [];
let running = false;

export const useWaveformStore = create<WaveformState>()((set, get) => {
  const pump = async () => {
    if (running) return;
    running = true;
    while (queue.length > 0) {
      const id = queue.shift() as number;
      try {
        const data = await mediaWaveform(id);
        set((s) => ({ peaks: new Map(s.peaks).set(id, data) }));
      } catch {
        set((s) => ({ peaks: new Map(s.peaks).set(id, "error") }));
      }
    }
    running = false;
  };
  return {
    peaks: new Map(),
    request: (id) => {
      if (get().peaks.has(id)) return;
      set((s) => ({ peaks: new Map(s.peaks).set(id, "loading") }));
      queue.push(id);
      void pump();
    },
    forget: (id) =>
      set((s) => {
        if (!s.peaks.has(id)) return {};
        const peaks = new Map(s.peaks);
        peaks.delete(id);
        return { peaks };
      }),
    retain: (ids) =>
      set((s) => {
        const stale = [...s.peaks.keys()].filter((id) => !ids.has(id) && s.peaks.get(id) !== "loading");
        if (stale.length === 0) return {};
        const peaks = new Map(s.peaks);
        stale.forEach((id) => peaks.delete(id));
        return { peaks };
      }),
  };
});
