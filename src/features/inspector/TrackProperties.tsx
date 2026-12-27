import { Button, Readout } from "@/components/ui";
import { useSelectionStore } from "@/store/selectionStore";
import { useTimelineStore } from "@/store/timelineStore";
import type { Track } from "@/types/project";
import { InspectorSection } from "./InspectorSection";

interface TrackPropertiesProps {
  track: Track;
}

export function TrackProperties({ track }: TrackPropertiesProps) {
  const removeTrack = useTimelineStore((s) => s.removeTrack);
  const select = useSelectionStore((s) => s.select);
  const isVideo = track.kind === "video";

  return (
    <>
      <InspectorSection title={track.name}>
        <Readout label="Type" value={isVideo ? "Video track" : "Audio track"} />
        <Readout label="Clips" value="0" />
        {isVideo ? (
          <Readout label="Visible" value={track.hidden ? "No" : "Yes"} />
        ) : (
          <Readout label="Muted" value={track.muted ? "Yes" : "No"} />
        )}
        <Readout label="Locked" value={track.locked ? "Yes" : "No"} />
      </InspectorSection>

      <div className="flex gap-2 px-3 py-3">
        <Button size="sm" variant="ghost" onClick={() => select(null)}>
          Project settings
        </Button>
        <Button size="sm" icon="trash" className="ml-auto" disabled={track.locked} onClick={() => removeTrack(track.id)}>
          Delete track
        </Button>
      </div>
    </>
  );
}
