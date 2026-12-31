/**
 * Export job state. Starting an export has two stages: the UI samples the
 * timeline into an export plan (fast; cancellable here), then Rust renders it
 * in the background and reports progress through events until it finishes.
 * Output settings are remembered between launches.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import {
  cancelExport,
  chooseExportDestination,
  type ExportDestination,
  type ExportSettings,
  startExport,
  writeExportSubtitles,
} from "@/lib/tauri/commands";
import { formatSrt } from "@/timeline/srt";
import { exportCues, subtitleTracks } from "@/timeline/subtitles";
import type { Project } from "@/timeline/model";
import {
  type ExportFinishedEvent,
  type ExportProgressEvent,
  onExportFinished,
  onExportProgress,
} from "@/lib/tauri/events";
import { buildExportPlan, timelineFrameCount } from "@/render/export";
import { errorMessage } from "@/types/system";
import type { AspectRatio, FrameRate } from "@/types/project";
import { useMediaStore } from "./mediaStore";
import { useProjectStore } from "./projectStore";

export type ExportResolution = "720p" | "1080p";
export const EXPORT_FRAME_RATES = [24, 25, 30, 60] as const;

export interface ExportOptions {
  resolution: ExportResolution;
  /** null = the project's frame rate. */
  fps: FrameRate | null;
  /** Mbit/s; null = recommended for the resolution and frame rate. */
  videoMbps: number | null;
  audioBitrate: 96 | 128 | 160 | 192 | 256 | 320;
  sampleRate: 44100 | 48000;
  channels: 1 | 2;
  encoder: "x264" | "qsv";
  speed: "fast" | "balanced" | "quality";
  /** Draw subtitle tracks into the video. */
  burnSubtitles: boolean;
  /** Also write the subtitles as `<video>.srt` next to the export. */
  srtSidecar: boolean;
}

export const DEFAULT_OPTIONS: ExportOptions = {
  resolution: "1080p",
  fps: null,
  videoMbps: null,
  audioBitrate: 192,
  sampleRate: 48000,
  channels: 2,
  encoder: "x264",
  speed: "balanced",
  burnSubtitles: true,
  srtSidecar: false,
};

/** Export settings read from a project file: unknown or invalid fields keep the defaults. */
export function parseExportOptions(v: unknown): ExportOptions | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const pick = <T,>(key: keyof ExportOptions, ok: (x: unknown) => x is T, fallback: T): T => (ok(o[key]) ? (o[key] as T) : fallback);
  const among =
    <T,>(list: readonly T[]) =>
    (x: unknown): x is T =>
      list.includes(x as T);
  const d = DEFAULT_OPTIONS;
  const isBool = (x: unknown): x is boolean => typeof x === "boolean";
  return {
    resolution: pick("resolution", among(["720p", "1080p"] as const), d.resolution),
    fps: o.fps === null ? null : pick("fps", among([24, 25, 30, 50, 60] as const), d.fps),
    videoMbps:
      typeof o.videoMbps === "number" && Number.isFinite(o.videoMbps) && o.videoMbps >= 0.5 && o.videoMbps <= 100
        ? o.videoMbps
        : null,
    audioBitrate: pick("audioBitrate", among([96, 128, 160, 192, 256, 320] as const), d.audioBitrate),
    sampleRate: pick("sampleRate", among([44100, 48000] as const), d.sampleRate),
    channels: pick("channels", among([1, 2] as const), d.channels),
    encoder: pick("encoder", among(["x264", "qsv"] as const), d.encoder),
    speed: pick("speed", among(["fast", "balanced", "quality"] as const), d.speed),
    burnSubtitles: pick("burnSubtitles", isBool, d.burnSubtitles),
    srtSidecar: pick("srtSidecar", isBool, d.srtSidecar),
  };
}

/** Output size for an aspect ratio at a 720 or 1080 px short side (always even). */
export function exportSize(ratio: AspectRatio, resolution: ExportResolution): { width: number; height: number } {
  const s = resolution === "720p" ? 720 : 1080;
  const [a, b] = ratio.split(":").map(Number) as [number, number];
  const even = (x: number) => Math.round(x / 2) * 2;
  return a >= b ? { width: even((s * a) / b), height: s } : { width: s, height: even((s * b) / a) };
}

/** Recommended H.264 bitrate (Mbit/s), in line with common upload guidelines. */
export function recommendedMbps(width: number, height: number, fps: number): number {
  const pixels = width * height;
  const base = pixels >= 1920 * 1080 * 0.9 ? 10 : pixels >= 1280 * 720 * 0.9 ? 5 : 2.5;
  return fps > 30 ? base * 1.5 : base;
}

export type JobPhase = "preparing" | "rendering" | "finalizing";

export interface ExportJob {
  jobId: number | null;
  fileName: string;
  phase: JobPhase;
  progress: number;
  frame: number;
  totalFrames: number;
  speed: number;
  etaSeconds: number | null;
  startedAt: number;
}

export interface ExportResult extends ExportFinishedEvent {
  fileName: string;
}

interface ExportState {
  options: ExportOptions;
  dialogOpen: boolean;
  destination: ExportDestination | null;
  job: ExportJob | null;
  result: ExportResult | null;
  error: string | null;
  setOptions: (patch: Partial<ExportOptions>) => void;
  openDialog: () => void;
  closeDialog: () => void;
  chooseDestination: () => Promise<void>;
  start: () => Promise<void>;
  cancel: () => Promise<void>;
  dismissResult: () => void;
}

let abort: AbortController | null = null;
/** SRT text to write next to the video when the export finishes. */
let sidecar: string | null = null;

/** The project as exported: subtitle tracks hidden unless they are burned in. */
export function projectForExport(project: Project, options: ExportOptions): Project {
  if (options.burnSubtitles || !project.tracks.some((t) => t.subtitles)) return project;
  return { ...project, tracks: project.tracks.map((t) => (t.subtitles ? { ...t, hidden: true } : t)) };
}

/** Every visible subtitle track's cues, in time order, as SRT. Null when there are none. */
export function subtitlesSrt(project: Project): string | null {
  const cues = subtitleTracks(project)
    .filter((t) => !t.hidden)
    .flatMap((t) => exportCues(project, t.id));
  return cues.length > 0 ? formatSrt(cues) : null;
}

/** Resolved output parameters for the current project. */
export function resolveOptions(o: ExportOptions, ratio: AspectRatio, projectFps: FrameRate) {
  const size = exportSize(ratio, o.resolution);
  const fps = o.fps ?? projectFps;
  const mbps = o.videoMbps ?? recommendedMbps(size.width, size.height, fps);
  return { ...size, fps, mbps };
}

export const useExportStore = create<ExportState>()(
  persist(
    (set, get) => ({
      options: DEFAULT_OPTIONS,
      dialogOpen: false,
      destination: null,
      job: null,
      result: null,
      error: null,
      setOptions: (patch) => set((s) => ({ options: { ...s.options, ...patch } })),
      openDialog: () => set({ dialogOpen: true, error: null }),
      closeDialog: () => set({ dialogOpen: false }),

      chooseDestination: async () => {
        const name = useProjectStore.getState().project.name || "Untitled";
        try {
          const d = await chooseExportDestination(name);
          if (d) set({ destination: d, error: null });
        } catch (e) {
          set({ error: errorMessage(e) });
        }
      },

      start: async () => {
        const { destination, options, job } = get();
        if (!destination || job) return;
        const edited = useProjectStore.getState().project;
        const project = projectForExport(edited, options);
        sidecar = options.srtSidecar ? subtitlesSrt(edited) : null;
        const assets = new Map(useMediaStore.getState().assets.map((a) => [a.id, a]));
        const out = resolveOptions(options, project.settings.aspectRatio, project.settings.frameRate);
        const count = timelineFrameCount(project, out.fps);
        if (count < 1) {
          set({ error: "The timeline is empty." });
          return;
        }
        const base: ExportJob = {
          jobId: null,
          fileName: destination.fileName,
          phase: "preparing",
          progress: 0,
          frame: 0,
          totalFrames: count,
          speed: 0,
          etaSeconds: null,
          startedAt: Date.now(),
        };
        set({ job: base, result: null, error: null });
        abort = new AbortController();
        try {
          const plan = await buildExportPlan(project, assets, {
            width: out.width,
            height: out.height,
            fps: out.fps,
            start: 0,
            count,
            signal: abort.signal,
            // Sampling is the first ~2% of the bar.
            onProgress: (f) => set((s) => (s.job ? { job: { ...s.job, progress: f * 0.02 } } : {})),
          });
          const settings: ExportSettings = {
            videoBitrate: Math.round(out.mbps * 1000),
            audioBitrate: options.audioBitrate,
            sampleRate: options.sampleRate,
            channels: options.channels,
            encoder: options.encoder,
            speed: options.speed,
          };
          const jobId = await startExport(destination.token, plan, settings);
          set((s) => (s.job ? { job: { ...s.job, jobId, phase: "rendering" } } : {}));
        } catch (e) {
          const cancelled = e instanceof DOMException && e.name === "AbortError";
          set({
            job: null,
            result: {
              jobId: -1,
              status: cancelled ? "cancelled" : "failed",
              path: null,
              error: cancelled ? null : errorMessage(e),
              elapsedSeconds: 0,
              fileSize: null,
              fileName: destination.fileName,
            },
          });
        } finally {
          abort = null;
        }
      },

      cancel: async () => {
        const job = get().job;
        if (!job) return;
        if (job.jobId === null) abort?.abort();
        else await cancelExport(job.jobId);
      },

      dismissResult: () => set({ result: null }),
    }),
    {
      name: "clipforge.export",
      partialize: (s) => ({ options: s.options }),
      // Options saved by older versions lack newer fields.
      merge: (persisted, current) => {
        const p = persisted as { options?: unknown } | undefined;
        return { ...current, options: parseExportOptions(p?.options) ?? current.options };
      },
    },
  ),
);

function onProgress(e: ExportProgressEvent): void {
  useExportStore.setState((s) =>
    s.job && (s.job.jobId === e.jobId || s.job.jobId === null)
      ? {
          job: {
            ...s.job,
            jobId: e.jobId,
            phase: e.phase,
            // Rust reports 0..1 of rendering; sampling took the first 2%.
            progress: 0.02 + 0.98 * e.progress,
            frame: e.frame,
            totalFrames: e.totalFrames,
            speed: e.speed,
            etaSeconds: e.etaSeconds,
          },
        }
      : {},
  );
}

function onFinished(e: ExportFinishedEvent): void {
  const srt = sidecar;
  sidecar = null;
  if (e.status === "done" && srt !== null) {
    writeExportSubtitles(e.jobId, srt).catch((err: unknown) =>
      useExportStore.setState({ error: `The video was saved, but the subtitle file could not be written: ${errorMessage(err)}` }),
    );
  }
  useExportStore.setState((s) => ({
    job: null,
    result: { ...e, fileName: s.job?.fileName ?? e.path?.split(/[\\/]/).pop() ?? "video.mp4" },
    // A finished file can't be the target again without asking.
    destination: e.status === "done" ? null : s.destination,
  }));
}

/** Subscribes to the backend's export events (once, at startup). */
export async function initExportEvents(): Promise<() => void> {
  const offs = await Promise.all([onExportProgress(onProgress), onExportFinished(onFinished)]);
  return () => offs.forEach((off) => off());
}
