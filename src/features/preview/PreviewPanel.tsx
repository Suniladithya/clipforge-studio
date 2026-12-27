import { memo } from "react";
import { Icon, Panel, PanelHeader } from "@/components/ui";
import { useProjectStore } from "@/store/projectStore";
import { resolutionFor } from "@/types/project";
import { TransportBar } from "./TransportBar";

export const PreviewPanel = memo(function PreviewPanel() {
  const aspectRatio = useProjectStore((s) => s.project.settings.aspectRatio);
  const frameRate = useProjectStore((s) => s.project.settings.frameRate);
  const clipCount = useProjectStore((s) => Object.keys(s.project.clips).length);
  const { width, height } = resolutionFor(aspectRatio);

  return (
    <Panel label="Preview monitor" className="h-full">
      <PanelHeader
        title="Preview"
        icon="monitor"
        actions={
          <span className="font-mono text-2xs text-fg-subtle">
            {width}×{height} · {frameRate} fps
          </span>
        }
      />

      {/* Size container: the frame fits the largest box of the project's aspect ratio. */}
      <div className="flex min-h-0 flex-1 items-center justify-center bg-app/60 p-4 [container-type:size]">
        <div
          className="flex items-center justify-center rounded-sm bg-black shadow-[0_0_0_1px_var(--color-border)]"
          style={{
            aspectRatio: `${width} / ${height}`,
            width: `min(100cqw, calc(100cqh * ${width / height}))`,
          }}
        >
          <div className="flex flex-col items-center gap-2 px-4 text-center text-fg-subtle">
            <Icon name="film" size={22} />
            <span className="text-xs">
              {clipCount === 0 ? "Timeline is empty" : "Preview rendering arrives in the playback phase"}
            </span>
          </div>
        </div>
      </div>

      <TransportBar />
    </Panel>
  );
});
