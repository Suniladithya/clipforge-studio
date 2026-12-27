import { memo } from "react";
import { addAssetAtPlayhead } from "@/features/timeline/actions";
import { beginAssetDrag } from "@/features/timeline/interactions";
import { Icon, IconButton, Spinner } from "@/components/ui";
import { cn } from "@/lib/cn";
import { formatDuration } from "@/lib/format";
import { useMediaStore } from "@/store/mediaStore";
import type { MediaAsset } from "@/types/media";
import { KIND_ICON, MediaThumbnail } from "./MediaThumbnail";

interface MediaCardProps {
  asset: MediaAsset;
  selected: boolean;
  onSelect: (id: number) => void;
  onRemove: (id: number) => void;
}

function subtitle(a: MediaAsset): string {
  if (a.status === "processing") return "Analysing…";
  if (a.status === "error") return "Import failed";
  if (a.missing) return "File missing";
  if (a.width && a.height && a.kind !== "audio") return `${a.width}×${a.height}`;
  if (a.audioChannels) return a.audioChannels === 1 ? "Mono" : a.audioChannels === 2 ? "Stereo" : `${a.audioChannels} ch`;
  return a.kind;
}

export const MediaCard = memo(function MediaCard({ asset, selected, onSelect, onRemove }: MediaCardProps) {
  const failed = asset.status === "error";
  const proxyPending = asset.status === "ready" && (asset.proxyStatus === "pending" || asset.proxyStatus === "processing");
  const proxyFailed = asset.status === "ready" && asset.proxyStatus === "error";
  const proxyProgress = useMediaStore((s) => s.proxyProgress[asset.id]);

  return (
    <li className="group relative [contain-intrinsic-size:auto_150px] [content-visibility:auto]">
      <button
        type="button"
        aria-pressed={selected}
        title={
          failed && asset.error
            ? `${asset.fileName}\n${asset.error}`
            : `${asset.filePath}\nDrag onto the timeline, or double-click to add at the playhead`
        }
        onClick={() => onSelect(asset.id)}
        onPointerDown={(e) => beginAssetDrag(e, asset)}
        onDoubleClick={() => asset.status === "ready" && addAssetAtPlayhead(asset)}
        onKeyDown={(e) => {
          if (e.key === "Delete") {
            e.preventDefault();
            onRemove(asset.id);
          }
        }}
        className={cn(
          "flex w-full flex-col overflow-hidden rounded-md border text-left transition-colors",
          selected ? "border-accent bg-surface" : "border-border bg-panel-raised hover:border-border-strong",
        )}
      >
        {/* overflow-hidden stops tall thumbnails from stretching the 16:9 box */}
        <div className="relative aspect-video w-full overflow-hidden">
          <MediaThumbnail asset={asset} className="h-full w-full" />

          {asset.status === "processing" && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/55 text-accent">
              <Spinner size={18} label={`Analysing ${asset.fileName}`} />
            </div>
          )}
          {(failed || asset.missing) && (
            <span
              className={cn(
                "absolute top-1 left-1 flex items-center gap-1 rounded px-1 py-0.5 text-[10px] font-semibold",
                failed ? "bg-rose-600 text-white" : "bg-amber-500 text-black",
              )}
            >
              <Icon name={failed ? "alert" : "fileMissing"} size={10} />
              {failed ? "Error" : "Missing"}
            </span>
          )}
          {proxyPending && (
            <div
              className="absolute inset-x-0 bottom-0 h-1 bg-black/60"
              role="progressbar"
              aria-label={`Preparing preview copy of ${asset.fileName}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={proxyProgress !== undefined ? Math.round(proxyProgress * 100) : undefined}
              title="Preparing a lightweight preview copy for smooth playback"
            >
              <div
                className={cn("h-full bg-accent transition-[width]", proxyProgress === undefined && "animate-pulse")}
                style={{ width: `${Math.round((proxyProgress ?? 0.08) * 100)}%` }}
              />
            </div>
          )}
          {asset.durationSeconds !== null && (
            <span className="absolute right-1 bottom-1 rounded bg-black/75 px-1 font-mono text-[10px] text-white tabular-nums">
              {formatDuration(asset.durationSeconds)}
            </span>
          )}
        </div>

        <div className="flex min-w-0 items-center gap-1.5 px-1.5 py-1.5">
          <Icon name={KIND_ICON[asset.kind]} size={12} className="shrink-0 text-fg-subtle" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs text-fg">{asset.fileName}</p>
            <p className={cn("truncate text-[10px]", failed ? "text-rose-400" : "text-fg-subtle")}>{subtitle(asset)}</p>
          </div>
        </div>
      </button>

      {proxyFailed && (
        <IconButton
          icon="refresh"
          label={`Retry the preview copy of ${asset.fileName}`}
          title={`${asset.proxyError ?? "Preview copy failed"}\nClick to retry`}
          size="xs"
          className="absolute top-1 left-1 bg-amber-500 text-black hover:bg-amber-400 hover:text-black"
          onClick={() => void useMediaStore.getState().retryProxy(asset.id)}
        />
      )}
      {asset.status === "ready" && (
        <IconButton
          icon="plus"
          label={`Add ${asset.fileName} to the timeline at the playhead`}
          size="xs"
          className="absolute top-1 right-8 bg-black/60 text-white opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-accent hover:text-accent-fg"
          onClick={() => addAssetAtPlayhead(asset)}
        />
      )}
      <IconButton
        icon="trash"
        label={`Remove ${asset.fileName} from project`}
        title="Remove from project (the file on disk is kept)"
        size="xs"
        className="absolute top-1 right-1 bg-black/60 text-white opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-rose-600 hover:text-white"
        onClick={() => onRemove(asset.id)}
      />
    </li>
  );
});
