import { Spinner } from "@/components/ui";
import { useMediaStore } from "@/store/mediaStore";

/** Progress of the running import batch, driven by backend events. */
export function ImportProgress() {
  const batch = useMediaStore((s) => s.batch);
  if (!batch) return null;
  const percent = Math.round((batch.done / Math.max(1, batch.total)) * 100);

  return (
    <div className="shrink-0 border-b border-border px-2.5 py-2" aria-live="polite">
      <div className="mb-1.5 flex items-center gap-2 text-2xs text-fg-muted">
        <Spinner size={10} className="text-accent" label="Importing" />
        <span>
          Analysing media: {batch.done} of {batch.total}
        </span>
        <span className="ml-auto font-mono tabular-nums">{percent}%</span>
      </div>
      <div
        role="progressbar"
        aria-label="Import progress"
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
        className="h-1 overflow-hidden rounded-full bg-surface"
      >
        <div className="h-full bg-accent transition-[width] duration-300" style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}
