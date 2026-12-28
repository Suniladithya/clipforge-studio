import { formatDuration } from "@/lib/format";
import { type ExportJob, useExportStore } from "@/store/exportStore";

const PHASE: Record<ExportJob["phase"], string> = {
  preparing: "Preparing the timeline…",
  rendering: "Rendering",
  finalizing: "Writing the MP4…",
};

/** Progress bar, percentage, frames, speed and time left of the running export. */
export function ExportProgressView({ compact = false }: { compact?: boolean }) {
  const job = useExportStore((s) => s.job);
  if (!job) return null;
  const pct = Math.floor(job.progress * 100);
  const elapsed = (Date.now() - job.startedAt) / 1000;
  return (
    <div className="flex flex-col gap-2 text-xs" data-testid="export-progress">
      {!compact && <p className="truncate font-medium text-fg">{job.fileName}</p>}
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-fg-muted">{PHASE[job.phase]}</span>
        <span className="font-mono text-sm text-fg tabular-nums" data-testid="export-percent">
          {pct}%
        </span>
      </div>
      <div
        role="progressbar"
        aria-label="Export progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="h-2 overflow-hidden rounded-full bg-surface"
      >
        <div
          className="h-full rounded-full bg-accent transition-[width] duration-300"
          style={{ width: `${job.progress * 100}%` }}
        />
      </div>
      <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-fg-subtle tabular-nums">
        <span>
          Frame {job.frame.toLocaleString()} of {job.totalFrames.toLocaleString()}
          {job.speed > 0 && ` · ${job.speed.toFixed(1)} fps`}
        </span>
        <span data-testid="export-eta">
          {job.etaSeconds !== null
            ? `About ${formatDuration(Math.max(1, job.etaSeconds))} left`
            : job.phase === "finalizing"
              ? "Almost done"
              : "Estimating time left…"}
          {!compact && ` · ${formatDuration(elapsed)} elapsed`}
        </span>
      </div>
    </div>
  );
}
