import { Button, Notice, Readout, Spinner } from "@/components/ui";
import {
  formatBytes,
  formatChannels,
  formatDateTime,
  formatDuration,
  formatFrameRate,
  formatResolution,
  formatSampleRate,
} from "@/lib/format";
import { MediaThumbnail } from "@/features/media-library/MediaThumbnail";
import { useMediaStore } from "@/store/mediaStore";
import type { MediaAsset } from "@/types/media";
import { InspectorSection } from "./InspectorSection";

const KIND_LABEL = { video: "Video", audio: "Audio", image: "Image" } as const;

interface MediaPropertiesProps {
  asset: MediaAsset;
}

export function MediaProperties({ asset }: MediaPropertiesProps) {
  const remove = useMediaStore((s) => s.remove);
  const retry = useMediaStore((s) => s.retry);
  const a = asset;
  const hasVisual = a.kind !== "audio" && a.width !== null && a.height !== null;
  const hasAudio = a.audioCodec !== null;

  return (
    <>
      <div className="p-3 pb-0">
        <MediaThumbnail asset={a} className="aspect-video w-full rounded-md border border-border" />
      </div>

      <InspectorSection title={a.fileName}>
        {a.status === "processing" && (
          <p className="flex items-center gap-2 text-xs text-fg-muted">
            <Spinner size={12} className="text-accent" /> Analysing with FFprobe…
          </p>
        )}
        {a.status === "error" && <Notice tone="error" title="Import failed" details={a.error ? [a.error] : []} />}
        {a.missing && (
          <Notice
            tone="warning"
            title="Original file not found"
            details={["It was moved, renamed or deleted. Remove it and import the file again from its new location."]}
          />
        )}
        <Readout label="Type" value={KIND_LABEL[a.kind]} />
        <Readout label="File size" value={formatBytes(a.fileSize)} />
        {a.durationSeconds !== null && <Readout label="Duration" value={formatDuration(a.durationSeconds)} />}
        <div className="flex flex-col gap-1 text-xs">
          <span className="text-fg-subtle">Location</span>
          <span className="font-mono text-2xs break-all text-fg-muted select-text" title={a.filePath}>
            {a.filePath}
          </span>
        </div>
        <Readout label="Imported" value={formatDateTime(a.importedAt)} />
      </InspectorSection>

      {a.status === "ready" && (hasVisual || a.videoCodec) && (
        <InspectorSection title={a.kind === "image" ? "Image" : "Video"}>
          {hasVisual && <Readout label="Resolution" value={formatResolution(a.width ?? 0, a.height ?? 0)} />}
          {a.frameRate !== null && <Readout label="Frame rate" value={formatFrameRate(a.frameRate)} />}
          {a.videoCodec && <Readout label="Codec" value={a.videoCodec} />}
        </InspectorSection>
      )}

      {a.status === "ready" && hasAudio && (
        <InspectorSection title="Audio">
          <Readout label="Codec" value={a.audioCodec ?? ""} />
          {a.audioChannels !== null && <Readout label="Channels" value={formatChannels(a.audioChannels)} />}
          {a.sampleRate !== null && <Readout label="Sample rate" value={formatSampleRate(a.sampleRate)} />}
        </InspectorSection>
      )}

      {a.status === "ready" && a.kind === "video" && !hasAudio && (
        <p className="px-3 py-2 text-xs text-fg-subtle">This video has no audio track.</p>
      )}

      <div className="flex flex-wrap gap-2 px-3 py-3">
        {a.status === "error" && !a.missing && (
          <Button size="sm" icon="refresh" onClick={() => void retry(a.id)}>
            Retry
          </Button>
        )}
        <Button
          size="sm"
          icon="trash"
          className="ml-auto"
          title="Removes it from this project only. The file on disk is kept."
          onClick={() => void remove([a.id])}
        >
          Remove from project
        </Button>
      </div>
    </>
  );
}
