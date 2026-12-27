import { memo, useEffect, useRef } from "react";
import { EmptyState, Panel, ScrollArea } from "@/components/ui";
import { useSelectionStore } from "@/store/selectionStore";
import { MIN_TIMELINE_SECONDS, useTimelineStore } from "@/store/timelineStore";
import { RULER_HEIGHT, TRACK_HEADER_WIDTH, majorIntervalFor } from "./constants";
import { TimelineToolbar } from "./TimelineToolbar";
import { TimeRuler } from "./TimeRuler";
import { TrackHeader } from "./TrackHeader";
import { TrackLane } from "./TrackLane";

const WHEEL_ZOOM_FACTOR = 1.15;

export const TimelinePanel = memo(function TimelinePanel() {
  const tracks = useTimelineStore((s) => s.tracks);
  const pxPerSecond = useTimelineStore((s) => s.pxPerSecond);
  const playheadSeconds = useTimelineStore((s) => s.playheadSeconds);
  const selectedTrackId = useSelectionStore((s) => (s.selection?.kind === "track" ? s.selection.id : null));
  const select = useSelectionStore((s) => s.select);
  const setPlayhead = useTimelineStore((s) => s.setPlayhead);

  const scrollRef = useRef<HTMLDivElement>(null);
  const contentWidth = MIN_TIMELINE_SECONDS * pxPerSecond;
  const gridPx = majorIntervalFor(pxPerSecond) * pxPerSecond;

  // Ctrl + wheel zooms. Needs a non-passive listener to stop the page zooming.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const { pxPerSecond: current, setZoom } = useTimelineStore.getState();
      setZoom(e.deltaY < 0 ? current * WHEEL_ZOOM_FACTOR : current / WHEEL_ZOOM_FACTOR);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  return (
    <Panel label="Timeline" className="h-full">
      <TimelineToolbar />

      <ScrollArea ref={scrollRef} axis="both" className="relative">
        <div className="relative min-h-full" style={{ width: TRACK_HEADER_WIDTH + contentWidth }}>
          {/* Ruler row: sticks to the top; its corner cell sticks to the left. */}
          <div className="sticky top-0 z-40 flex">
            <div
              className="sticky left-0 z-10 flex shrink-0 items-center border-r border-b border-border bg-panel-raised px-3 text-2xs text-fg-subtle"
              style={{ width: TRACK_HEADER_WIDTH, height: RULER_HEIGHT }}
            >
              Tracks
            </div>
            <TimeRuler
              pxPerSecond={pxPerSecond}
              durationSeconds={MIN_TIMELINE_SECONDS}
              playheadSeconds={playheadSeconds}
              onSeek={setPlayhead}
            />
          </div>

          {tracks.map((track) => (
            <div key={track.id} className="flex">
              <TrackHeader track={track} selected={track.id === selectedTrackId} />
              <TrackLane track={track} width={contentWidth} gridPx={gridPx} onClick={() => select(null)} />
            </div>
          ))}

          {tracks.length === 0 && (
            <div className="sticky left-0 w-[480px]">
              <EmptyState icon="plus" title="No tracks" description="Add a video or audio track from the toolbar." />
            </div>
          )}

          {/* Playhead line: above lanes, below sticky track headers and ruler. */}
          <div
            className="pointer-events-none absolute bottom-0 z-20 w-px bg-playhead"
            style={{ top: RULER_HEIGHT, left: TRACK_HEADER_WIDTH + playheadSeconds * pxPerSecond }}
          />
        </div>
      </ScrollArea>
    </Panel>
  );
});
