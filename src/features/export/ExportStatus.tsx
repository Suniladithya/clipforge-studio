import { Button, Icon, IconButton } from "@/components/ui";
import { revealExport } from "@/lib/tauri/commands";
import { formatBytes, formatDuration } from "@/lib/format";
import { useExportStore } from "@/store/exportStore";
import { ExportProgressView } from "./ExportProgressView";

/**
 * Floating card (bottom right): progress of an export running in the
 * background, then its result: done (with "Show in folder"), cancelled or failed.
 */
export function ExportStatus() {
  const job = useExportStore((s) => s.job);
  const result = useExportStore((s) => s.result);
  const dialogOpen = useExportStore((s) => s.dialogOpen);
  const openDialog = useExportStore((s) => s.openDialog);
  const cancel = useExportStore((s) => s.cancel);
  const dismiss = useExportStore((s) => s.dismissResult);

  if (job && !dialogOpen) {
    return (
      <Card>
        <div className="flex items-center gap-2">
          <Icon name="export" size={14} className="text-accent" />
          <button
            type="button"
            className="min-w-0 flex-1 truncate text-left text-xs font-medium hover:underline"
            onClick={openDialog}
          >
            Exporting {job.fileName}
          </button>
          <IconButton icon="x" label="Cancel export" size="xs" onClick={() => void cancel()} />
        </div>
        <ExportProgressView compact />
      </Card>
    );
  }
  if (!result) return null;
  const done = result.status === "done";
  return (
    <Card role={result.status === "failed" ? "alert" : "status"}>
      <div className="flex items-start gap-2" data-testid="export-result" data-status={result.status}>
        <Icon
          name={done ? "check" : "alert"}
          size={16}
          className={
            done
              ? "mt-0.5 text-emerald-400"
              : result.status === "failed"
                ? "mt-0.5 text-rose-400"
                : "mt-0.5 text-fg-subtle"
          }
        />
        <div className="min-w-0 flex-1 text-xs">
          <p className="font-medium text-fg">
            {done ? "Export finished" : result.status === "cancelled" ? "Export cancelled" : "Export failed"}
          </p>
          <p className="truncate text-fg-muted" title={result.path ?? undefined}>
            {result.fileName}
            {done &&
              result.fileSize !== null &&
              ` · ${formatBytes(result.fileSize)} · ${formatDuration(result.elapsedSeconds)}`}
          </p>
          {result.error && <p className="mt-1 break-words text-rose-300">{result.error}</p>}
        </div>
        <IconButton icon="x" label="Dismiss" size="xs" onClick={dismiss} />
      </div>
      {done && (
        <div className="flex justify-end">
          <Button size="sm" variant="secondary" icon="folder" onClick={() => void revealExport(result.jobId)}>
            Show in folder
          </Button>
        </div>
      )}
    </Card>
  );
}

function Card({ children, role }: { children: React.ReactNode; role?: string }) {
  return (
    <div
      role={role}
      className="fixed right-4 bottom-10 z-40 flex w-80 flex-col gap-2 rounded-lg border border-border bg-panel p-3 shadow-2xl"
    >
      {children}
    </div>
  );
}
