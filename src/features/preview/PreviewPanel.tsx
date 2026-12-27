import { memo, useCallback, useEffect, useRef, useState } from "react";
import { Icon, IconButton, Panel, PanelHeader, Select } from "@/components/ui";
import { getPlaybackEngine } from "@/playback/engine";
import {
  PREVIEW_RESOLUTIONS,
  PREVIEW_ZOOMS,
  usePlaybackStore,
  type PreviewResolution,
  type PreviewZoom,
} from "@/store/playbackStore";
import { useProjectStore } from "@/store/projectStore";
import { useSelectedClipIds } from "@/store/selectionStore";
import { resolutionFor } from "@/types/project";
import { toggleSoloSelection } from "./playbackActions";
import { TransportBar } from "./TransportBar";

const RESOLUTION_LABEL: Record<PreviewResolution, string> = {
  full: "Full",
  half: "1/2",
  quarter: "1/4",
};
const RESOLUTION_OPTIONS = (Object.keys(PREVIEW_RESOLUTIONS) as PreviewResolution[]).map((r) => ({
  value: r,
  label: RESOLUTION_LABEL[r],
}));
const ZOOM_OPTIONS = PREVIEW_ZOOMS.map((z) => ({
  value: z,
  label: z === "fit" ? "Fit" : `${z}%`,
}));

export const PreviewPanel = memo(function PreviewPanel() {
  const aspectRatio = useProjectStore((s) => s.project.settings.aspectRatio);
  const frameRate = useProjectStore((s) => s.project.settings.frameRate);
  const clipCount = useProjectStore((s) => Object.keys(s.project.clips).length);
  const { width, height } = resolutionFor(aspectRatio);
  const resolution = usePlaybackStore((s) => s.resolution);
  const setResolution = usePlaybackStore((s) => s.setResolution);
  const zoom = usePlaybackStore((s) => s.zoom);
  const setZoom = usePlaybackStore((s) => s.setZoom);
  const soloing = usePlaybackStore((s) => s.scope === "selection");
  const selectedCount = useSelectedClipIds().length;

  const monitorRef = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === monitorRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void monitorRef.current?.requestFullscreen();
  }, []);

  const scale = PREVIEW_RESOLUTIONS[resolution];
  return (
    <Panel label="Preview monitor" className="h-full">
      <PanelHeader
        title="Preview"
        icon="monitor"
        actions={
          <div className="flex items-center gap-1.5">
            <IconButton
              icon="solo"
              size="xs"
              label={soloing ? "Play the whole timeline" : "Preview only the selected clips"}
              pressed={soloing}
              disabled={!soloing && selectedCount === 0}
              onClick={toggleSoloSelection}
            />
            <div className="w-14">
              <Select<PreviewResolution>
                aria-label="Preview resolution"
                title={`Preview resolution ${Math.round(width * scale)}×${Math.round(height * scale)} (output ${width}×${height} · ${frameRate} fps)`}
                value={resolution}
                options={RESOLUTION_OPTIONS}
                onValueChange={setResolution}
                className="h-6 px-1.5 text-2xs"
              />
            </div>
            <div className="w-16">
              <Select<PreviewZoom>
                aria-label="Preview zoom"
                title="Preview zoom"
                value={zoom}
                options={ZOOM_OPTIONS}
                onValueChange={setZoom}
                className="h-6 px-1.5 text-2xs"
              />
            </div>
          </div>
        }
      />

      <div ref={monitorRef} className="flex min-h-0 flex-1 flex-col bg-app">
        {soloing && (
          <div className="shrink-0 bg-accent/15 px-3 py-1 text-center text-2xs text-accent">
            Previewing {selectedCount} selected {selectedCount === 1 ? "clip" : "clips"} only
          </div>
        )}
        <PreviewCanvas width={width} height={height} zoom={zoom} empty={clipCount === 0} />
      </div>

      <TransportBar onFullscreen={toggleFullscreen} fullscreen={fullscreen} />
    </Panel>
  );
});

interface PreviewCanvasProps {
  width: number;
  height: number;
  zoom: PreviewZoom;
  empty: boolean;
}

/** The composited frame. "Fit" fills the monitor; a percentage scrolls when larger. */
function PreviewCanvas({ width, height, zoom, empty }: PreviewCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = getPlaybackEngine();
    engine.attach(canvas);
    return () => engine.detach(canvas);
  }, []);

  const fit = zoom === "fit";
  const style = fit
    ? {
        aspectRatio: `${width} / ${height}`,
        width: `min(100cqw, calc(100cqh * ${width / height}))`,
      }
    : { width: (width * zoom) / 100, height: (height * zoom) / 100 };

  return (
    <div
      className={
        fit
          ? "flex min-h-0 flex-1 items-center justify-center p-4 [container-type:size]"
          : "grid min-h-0 flex-1 place-items-center overflow-auto p-4"
      }
    >
      <div className="relative shrink-0 bg-black shadow-[0_0_0_1px_var(--color-border)]" style={style}>
        <canvas ref={canvasRef} data-testid="preview-canvas" className="block h-full w-full" />
        {empty && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-fg-subtle">
            <Icon name="film" size={22} />
            <span className="text-xs">Timeline is empty</span>
          </div>
        )}
      </div>
    </div>
  );
}
