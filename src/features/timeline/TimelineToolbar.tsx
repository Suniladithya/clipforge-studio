import { Button, IconButton, Slider } from "@/components/ui";
import { ZOOM_LIMITS, useTimelineStore } from "@/store/timelineStore";

const EDIT_PENDING = "Clip editing arrives once media can be placed on the timeline";
const ZOOM_STEP = 1.25;

export function TimelineToolbar() {
  const pxPerSecond = useTimelineStore((s) => s.pxPerSecond);
  const setZoom = useTimelineStore((s) => s.setZoom);
  const addTrack = useTimelineStore((s) => s.addTrack);

  return (
    <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border bg-panel-raised px-2">
      <IconButton icon="scissors" label="Split clip" title={EDIT_PENDING} disabled />
      <IconButton icon="trash" label="Delete clip" title={EDIT_PENDING} disabled />
      <div className="mx-1 h-4 w-px bg-border" />
      <Button size="sm" variant="ghost" icon="plus" onClick={() => addTrack("video")}>
        Video track
      </Button>
      <Button size="sm" variant="ghost" icon="plus" onClick={() => addTrack("audio")}>
        Audio track
      </Button>

      <div className="ml-auto flex items-center gap-1.5">
        <IconButton icon="zoomOut" label="Zoom out" onClick={() => setZoom(pxPerSecond / ZOOM_STEP)} />
        <Slider
          label="Timeline zoom"
          className="w-28"
          min={ZOOM_LIMITS.min}
          max={ZOOM_LIMITS.max}
          step={1}
          value={pxPerSecond}
          onValueChange={setZoom}
        />
        <IconButton icon="zoomIn" label="Zoom in" onClick={() => setZoom(pxPerSecond * ZOOM_STEP)} />
      </div>
    </div>
  );
}
