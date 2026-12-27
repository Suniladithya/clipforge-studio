import { memo } from "react";
import { Panel, PanelHeader, ScrollArea } from "@/components/ui";
import { useTimelineStore } from "@/store/timelineStore";
import { ProjectSettings } from "./ProjectSettings";
import { TrackProperties } from "./TrackProperties";

export const InspectorPanel = memo(function InspectorPanel() {
  const selectedTrack = useTimelineStore((s) =>
    s.selectedTrackId ? (s.tracks.find((t) => t.id === s.selectedTrackId) ?? null) : null,
  );

  return (
    <Panel label="Properties inspector" className="h-full">
      <PanelHeader title="Properties" icon="sliders" />
      <ScrollArea>
        {selectedTrack ? <TrackProperties track={selectedTrack} /> : <ProjectSettings />}
      </ScrollArea>
    </Panel>
  );
});
