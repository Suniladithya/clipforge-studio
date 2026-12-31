import { useEffect, useMemo, useState } from "react";
import { Button, Dialog, Field, Icon, Notice, SegmentedControl, Select } from "@/components/ui";
import { exportCapabilities, isTauri } from "@/lib/tauri/commands";
import { formatBytes, formatDuration } from "@/lib/format";
import { timelineFrameCount } from "@/render/export";
import {
  EXPORT_FRAME_RATES,
  type ExportOptions,
  type ExportResolution,
  recommendedMbps,
  resolveOptions,
  useExportStore,
} from "@/store/exportStore";
import { useMediaStore } from "@/store/mediaStore";
import { useProjectStore } from "@/store/projectStore";
import { isMediaClip } from "@/timeline/model";
import type { FrameRate } from "@/types/project";
import { ExportProgressView } from "./ExportProgressView";

let qsvCache: boolean | null = null;

const SPEED_LABEL: Record<ExportOptions["speed"], string> = {
  fast: "Faster",
  balanced: "Balanced",
  quality: "Better quality",
};

/** Export settings, destination and, while rendering, live progress. */
export function ExportDialog() {
  const open = useExportStore((s) => s.dialogOpen);
  const close = useExportStore((s) => s.closeDialog);
  const job = useExportStore((s) => s.job);
  return (
    <Dialog
      open={open}
      onClose={close}
      title={job ? "Exporting video" : "Export video"}
      footer={job ? <ProgressFooter /> : <SettingsFooter />}
    >
      {job ? <ExportProgressView /> : <ExportSettingsForm />}
    </Dialog>
  );
}

function ProgressFooter() {
  const close = useExportStore((s) => s.closeDialog);
  const cancel = useExportStore((s) => s.cancel);
  return (
    <>
      <Button variant="ghost" onClick={close} title="Keep exporting in the background">
        Hide
      </Button>
      <Button variant="secondary" icon="x" onClick={() => void cancel()}>
        Cancel export
      </Button>
    </>
  );
}

function useExportFacts() {
  const project = useProjectStore((s) => s.project);
  const options = useExportStore((s) => s.options);
  const assets = useMediaStore((s) => s.assets);
  return useMemo(() => {
    const out = resolveOptions(options, project.settings.aspectRatio, project.settings.frameRate);
    const frames = timelineFrameCount(project, out.fps);
    const used = new Set<number>();
    for (const c of Object.values(project.clips)) if (isMediaClip(c)) used.add(c.assetId);
    const offline = assets.filter((a) => used.has(a.id) && a.missing).map((a) => a.fileName);
    return { out, frames, seconds: frames / out.fps, offline };
  }, [project, options, assets]);
}

function SettingsFooter() {
  const close = useExportStore((s) => s.closeDialog);
  const start = useExportStore((s) => s.start);
  const destination = useExportStore((s) => s.destination);
  const { frames } = useExportFacts();
  return (
    <>
      <Button variant="ghost" onClick={close}>
        Close
      </Button>
      <Button
        variant="primary"
        icon="export"
        disabled={!destination || frames < 1}
        title={!destination ? "Choose where to save the video first" : frames < 1 ? "The timeline is empty" : undefined}
        onClick={() => void start()}
      >
        Export
      </Button>
    </>
  );
}

function ExportSettingsForm() {
  const project = useProjectStore((s) => s.project);
  const options = useExportStore((s) => s.options);
  const setOptions = useExportStore((s) => s.setOptions);
  const destination = useExportStore((s) => s.destination);
  const chooseDestination = useExportStore((s) => s.chooseDestination);
  const error = useExportStore((s) => s.error);
  const { out, frames, seconds, offline } = useExportFacts();
  const [qsv, setQsv] = useState<boolean | null>(qsvCache);

  useEffect(() => {
    if (qsvCache !== null || !isTauri()) return;
    exportCapabilities()
      .then((c) => setQsv((qsvCache = c.qsv)))
      .catch(() => setQsv((qsvCache = false)));
  }, []);
  useEffect(() => {
    if (qsv === false && options.encoder === "qsv") setOptions({ encoder: "x264" });
  }, [qsv, options.encoder, setOptions]);

  const projectFps = project.settings.frameRate;
  const rates = [...new Set<number>([...EXPORT_FRAME_RATES, projectFps])].sort((a, b) => a - b);
  const recommended = recommendedMbps(out.width, out.height, out.fps);
  const sizeBytes = ((out.mbps * 1e6 + options.audioBitrate * 1e3) * seconds) / 8;

  return (
    <div className="flex flex-col gap-4 text-xs">
      <p className="text-fg-muted" data-testid="export-summary">
        MP4 · H.264 video, AAC audio · {out.width} × {out.height} · {out.fps} fps · {formatDuration(seconds)} ({frames}{" "}
        frames)
      </p>

      <Field label="Save to">
        {(id) => (
          <div className="flex items-center gap-2">
            <p
              id={id}
              className="min-w-0 flex-1 truncate rounded-md border border-border bg-surface px-2 py-1.5 text-fg-muted"
              title={destination?.path}
            >
              {destination ? destination.path : "Not chosen yet"}
            </p>
            <Button size="sm" variant="secondary" icon="folder" onClick={() => void chooseDestination()}>
              Choose…
            </Button>
          </div>
        )}
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Resolution">
          {(id) => (
            <SegmentedControl<ExportResolution>
              id={id}
              label="Resolution"
              value={options.resolution}
              options={["720p", "1080p"]}
              onValueChange={(resolution) => setOptions({ resolution })}
            />
          )}
        </Field>
        <Field label="Frame rate">
          {(id) => (
            <Select<number>
              id={id}
              value={out.fps}
              options={rates.map((r) => ({ value: r, label: `${r} fps${r === projectFps ? " (project)" : ""}` }))}
              onValueChange={(fps) => setOptions({ fps: fps === projectFps ? null : (fps as FrameRate) })}
            />
          )}
        </Field>
        <Field label="Video bitrate" hint={`Recommended: ${recommended} Mbit/s`}>
          {(id) => (
            <div className="flex items-center gap-2">
              <input
                id={id}
                type="number"
                min={0.5}
                max={100}
                step={0.5}
                value={out.mbps}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v)) setOptions({ videoMbps: Math.min(100, Math.max(0.5, v)) });
                }}
                className="h-8 w-20 rounded-md border border-border bg-surface px-2 text-[13px] text-fg focus:border-accent focus:outline-none"
              />
              <span className="text-fg-subtle">Mbit/s</span>
              {options.videoMbps !== null && (
                <button
                  type="button"
                  className="text-accent hover:underline"
                  onClick={() => setOptions({ videoMbps: null })}
                >
                  Use recommended
                </button>
              )}
            </div>
          )}
        </Field>
        <Field label="Encoder" hint={qsv === false ? "Intel Quick Sync isn't available on this computer" : undefined}>
          {(id) => (
            <Select<ExportOptions["encoder"]>
              id={id}
              value={options.encoder}
              options={[
                { value: "x264", label: "Software (x264)" },
                ...(qsv ? [{ value: "qsv" as const, label: "Hardware (Intel Quick Sync)" }] : []),
              ]}
              onValueChange={(encoder) => setOptions({ encoder })}
            />
          )}
        </Field>
        <Field label="Encoding speed">
          {(id) => (
            <SegmentedControl<ExportOptions["speed"]>
              id={id}
              label="Encoding speed"
              size="sm"
              value={options.speed}
              options={["fast", "balanced", "quality"]}
              getLabel={(s) => SPEED_LABEL[s]}
              onValueChange={(speed) => setOptions({ speed })}
            />
          )}
        </Field>
      </div>

      <div className="grid grid-cols-3 gap-3">
        <Field label="Audio bitrate">
          {(id) => (
            <Select<number>
              id={id}
              value={options.audioBitrate}
              options={[96, 128, 160, 192, 256, 320].map((b) => ({ value: b, label: `${b} kbit/s` }))}
              onValueChange={(b) => setOptions({ audioBitrate: b as ExportOptions["audioBitrate"] })}
            />
          )}
        </Field>
        <Field label="Sample rate">
          {(id) => (
            <Select<number>
              id={id}
              value={options.sampleRate}
              options={[
                { value: 48000, label: "48 kHz" },
                { value: 44100, label: "44.1 kHz" },
              ]}
              onValueChange={(r) => setOptions({ sampleRate: r as 44100 | 48000 })}
            />
          )}
        </Field>
        <Field label="Channels">
          {(id) => (
            <Select<number>
              id={id}
              value={options.channels}
              options={[
                { value: 2, label: "Stereo" },
                { value: 1, label: "Mono" },
              ]}
              onValueChange={(c) => setOptions({ channels: c as 1 | 2 })}
            />
          )}
        </Field>
      </div>

      {project.tracks.some((t) => t.subtitles) && (
        <Field label="Subtitles">
          {() => (
            <div className="flex flex-wrap gap-4 text-fg-muted">
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={options.burnSubtitles}
                  onChange={(e) => setOptions({ burnSubtitles: e.target.checked })}
                  className="accent-[var(--color-accent)]"
                />
                Burn into the video
              </label>
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={options.srtSidecar}
                  onChange={(e) => setOptions({ srtSidecar: e.target.checked })}
                  className="accent-[var(--color-accent)]"
                />
                Also save an .srt file next to the video
              </label>
            </div>
          )}
        </Field>
      )}

      <p className="flex items-center gap-1.5 text-fg-subtle">
        <Icon name="film" size={13} />
        Estimated file size: about {formatBytes(sizeBytes)}
      </p>

      {offline.length > 0 && (
        <Notice
          tone="warning"
          title={`${offline.length} media file${offline.length === 1 ? " is" : "s are"} offline`}
          details={[...offline, "They will appear as “Media offline” cards and be silent in the export."]}
          maxDetails={5}
        />
      )}
      {frames < 1 && (
        <Notice
          tone="warning"
          title="The timeline is empty"
          details={["Add clips to the timeline to export a video."]}
        />
      )}
      {error && <Notice tone="error" title="Couldn't export" details={[error]} />}
    </div>
  );
}
