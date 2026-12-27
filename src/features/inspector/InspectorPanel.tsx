import { memo } from "react";
import { Panel, PanelHeader, ScrollArea } from "@/components/ui";
import { useMediaStore } from "@/store/mediaStore";
import { useSelectionStore } from "@/store/selectionStore";
import { useTimelineStore } from "@/store/timelineStore";
import { MediaProperties } from "./MediaProperties";
import { ProjectSettings } from "./ProjectSettings";
import { TrackProperties } from "./TrackProperties";

export const InspectorPanel = memo(function InspectorPanel() {
  const selection = useSelectionStore((s) => s.selection);
  const track = useTimelineStore((s) =>
    selection?.kind === "track" ? (s.tracks.find((t) => t.id === selection.id) ?? null) : null,
  );
  const asset = useMediaStore((s) =>
    selection?.kind === "asset" ? (s.assets.find((a) => a.id === selection.id) ?? null) : null,
  );

  let content = <ProjectSettings />;
  if (track) content = <TrackProperties track={track} />;
  else if (asset) content = <MediaProperties asset={asset} />;

  return (
    <Panel label="Properties inspector" className="h-full">
      <PanelHeader title="Properties" icon="sliders" />
      <ScrollArea>{content}</ScrollArea>
    </Panel>
  );
});
