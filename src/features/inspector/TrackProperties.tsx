import { Button, Field, Readout, Slider } from "@/components/ui";
import { removeTrackCommand, updateTrackCommand } from "@/timeline/commands";
import type { Track } from "@/timeline/model";
import { TRACK_HEIGHT_LIMITS, clipsOnTrack } from "@/timeline/operations";
import { useProjectStore } from "@/store/projectStore";
import { useSelectionStore } from "@/store/selectionStore";
import { InspectorSection } from "./InspectorSection";

interface TrackPropertiesProps {
  track: Track;
}

export function TrackProperties({ track }: TrackPropertiesProps) {
  const execute = useProjectStore((s) => s.execute);
  const clipCount = useProjectStore((s) => clipsOnTrack(s.project, track.id).length);
  const select = useSelectionStore((s) => s.select);
  const isVideo = track.kind === "video";

  return (
    <>
      <InspectorSection title={track.name}>
        <Readout label="Type" value={isVideo ? "Video track" : "Audio track"} />
        <Readout label="Clips" value={String(clipCount)} />
        {isVideo ? (
          <Readout label="Visible" value={track.hidden ? "No" : "Yes"} />
        ) : (
          <Readout label="Muted" value={track.muted ? "Yes" : "No"} />
        )}
        <Readout label="Locked" value={track.locked ? "Yes" : "No"} />
        <Field label={`Height · ${track.height}px`}>
          {(id) => (
            <Slider
              id={id}
              label="Track height"
              min={TRACK_HEIGHT_LIMITS.min}
              max={TRACK_HEIGHT_LIMITS.max}
              step={4}
              value={track.height}
              onValueChange={(h) => execute({ ...updateTrackCommand(track.id, { height: h }, "Resize track"), mergeKey: `height:${track.id}` })}
            />
          )}
        </Field>
      </InspectorSection>

      <div className="flex gap-2 px-3 py-3">
        <Button size="sm" variant="ghost" onClick={() => select(null)}>
          Project settings
        </Button>
        <Button
          size="sm"
          icon="trash"
          className="ml-auto"
          disabled={track.locked}
          title={clipCount > 0 ? `Also deletes its ${clipCount} clip(s); undo with Ctrl+Z` : undefined}
          onClick={() => execute(removeTrackCommand(track.id))}
        >
          Delete track
        </Button>
      </div>
    </>
  );
}
