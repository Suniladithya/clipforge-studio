import { Button, IconButton, Slider } from "@/components/ui";
import { addTrackCommand } from "@/timeline/commands";
import { editableIds, projectDuration } from "@/timeline/operations";
import { formatTicksTimecode, ticksToSeconds } from "@/timeline/time";
import { useProjectStore } from "@/store/projectStore";
import { useSelectedClipIds } from "@/store/selectionStore";
import { ZOOM_LIMITS, useTimelineStore } from "@/store/timelineStore";
import { addTextAtPlayhead, canSplitAtPlayhead, deleteSelected, duplicateSelected, splitAtPlayhead } from "./actions";
import { TRACK_HEADER_WIDTH } from "./constants";
import { getViewport } from "./geometry";
import { ShortcutsHelp } from "./ShortcutsHelp";

const ZOOM_STEP = 1.25;

export function TimelineToolbar() {
  const pxPerSecond = useTimelineStore((s) => s.pxPerSecond);
  const snapping = useTimelineStore((s) => s.snapping);
  const setZoom = useTimelineStore((s) => s.setZoom);
  const toggleSnapping = useTimelineStore((s) => s.toggleSnapping);
  const execute = useProjectStore((s) => s.execute);
  const project = useProjectStore((s) => s.project);
  const playhead = useTimelineStore((s) => s.playhead);
  const selection = useSelectedClipIds();

  // Re-evaluated on every project/selection/playhead change (cheap).
  void playhead;
  const canSplit = canSplitAtPlayhead();
  const canEdit = editableIds(project, selection).length > 0;
  const duration = projectDuration(project);

  const zoomToFit = () => {
    const vp = getViewport();
    if (!vp || duration === 0) return;
    const seconds = ticksToSeconds(duration);
    setZoom(((vp.clientWidth - TRACK_HEADER_WIDTH - 40) / seconds) | 0);
    vp.scrollLeft = 0;
  };

  return (
    <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border bg-panel-raised px-2">
      <IconButton icon="scissors" label="Split at playhead (S)" disabled={!canSplit} onClick={splitAtPlayhead} />
      <IconButton icon="copy" label="Duplicate (Ctrl+D)" disabled={!canEdit} onClick={duplicateSelected} />
      <IconButton icon="trash" label="Delete (Del)" disabled={!canEdit} onClick={deleteSelected} />
      <div className="mx-1 h-4 w-px bg-border" />
      <Button size="sm" variant="ghost" icon="text" onClick={addTextAtPlayhead} title="Add a text clip at the playhead (T)">
        Text
      </Button>
      <Button size="sm" variant="ghost" icon="plus" onClick={() => execute(addTrackCommand("video"))}>
        Video track
      </Button>
      <Button size="sm" variant="ghost" icon="plus" onClick={() => execute(addTrackCommand("audio"))}>
        Audio track
      </Button>

      <div className="ml-auto flex items-center gap-1.5">
        <span className="mr-2 font-mono text-2xs text-fg-subtle tabular-nums" title="Sequence duration">
          {formatTicksTimecode(duration, project.settings.frameRate)}
        </span>
        <IconButton
          icon="magnet"
          label={snapping ? "Snapping on (N)" : "Snapping off (N)"}
          pressed={snapping}
          onClick={toggleSnapping}
        />
        <ShortcutsHelp />
        <div className="mx-1 h-4 w-px bg-border" />
        <IconButton icon="fit" label="Zoom to fit" disabled={duration === 0} onClick={zoomToFit} />
        <IconButton icon="zoomOut" label="Zoom out (-)" onClick={() => setZoom(pxPerSecond / ZOOM_STEP)} />
        <Slider
          label="Timeline zoom"
          className="w-28"
          min={ZOOM_LIMITS.min}
          max={ZOOM_LIMITS.max}
          step={1}
          value={pxPerSecond}
          onValueChange={setZoom}
        />
        <IconButton icon="zoomIn" label="Zoom in (=)" onClick={() => setZoom(pxPerSecond * ZOOM_STEP)} />
      </div>
    </div>
  );
}
