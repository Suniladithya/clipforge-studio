import { memo } from "react";
import { Panel, PanelHeader, ScrollArea } from "@/components/ui";
import { useMediaStore } from "@/store/mediaStore";
import { useProjectStore } from "@/store/projectStore";
import { useSelectionStore } from "@/store/selectionStore";
import { ClipProperties, MultiClipProperties } from "./ClipProperties";
import { MediaProperties } from "./MediaProperties";
import { ProjectSettings } from "./ProjectSettings";
import { TrackProperties } from "./TrackProperties";

export const InspectorPanel = memo(function InspectorPanel() {
  const selection = useSelectionStore((s) => s.selection);
  const track = useProjectStore((s) =>
    selection?.kind === "track" ? (s.project.tracks.find((t) => t.id === selection.id) ?? null) : null,
  );
  const clip = useProjectStore((s) =>
    selection?.kind === "clips" && selection.ids.length === 1 ? (s.project.clips[selection.ids[0]!] ?? null) : null,
  );
  const asset = useMediaStore((s) =>
    selection?.kind === "asset" ? (s.assets.find((a) => a.id === selection.id) ?? null) : null,
  );

  let content = <ProjectSettings />;
  if (track) content = <TrackProperties track={track} />;
  else if (clip) content = <ClipProperties clip={clip} />;
  else if (selection?.kind === "clips" && selection.ids.length > 1) content = <MultiClipProperties count={selection.ids.length} />;
  else if (asset) content = <MediaProperties asset={asset} />;

  return (
    <Panel label="Properties inspector" className="h-full">
      <PanelHeader title="Properties" icon="sliders" />
      <ScrollArea>{content}</ScrollArea>
    </Panel>
  );
});
