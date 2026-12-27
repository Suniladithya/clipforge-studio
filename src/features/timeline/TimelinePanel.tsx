import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EmptyState, Panel, ScrollArea } from "@/components/ui";
import { useMediaStore } from "@/store/mediaStore";
import { usePlaybackStore } from "@/store/playbackStore";
import { useSelectedClipIds, useSelectionStore } from "@/store/selectionStore";
import { pxPerTick, useDisplayProject, useTimelineStore } from "@/store/timelineStore";
import { clipEnd, type Clip, type MediaAsset } from "@/timeline/model";
import { projectDuration } from "@/timeline/operations";
import { TICKS_PER_SECOND, ticksToSeconds } from "@/timeline/time";
import {
  MIN_CONTENT_SECONDS,
  NEW_TRACK_ZONE_PX,
  RULER_HEIGHT,
  TAIL_SECONDS,
  TRACK_HEADER_WIDTH,
  majorIntervalFor,
} from "./constants";
import { registerViewport } from "./geometry";
import { beginLanePointer } from "./interactions";
import { MarqueeBox, Playhead, SnapGuide } from "./TimelineOverlays";
import { TimelineToolbar } from "./TimelineToolbar";
import { TimeRuler } from "./TimeRuler";
import { TrackHeader } from "./TrackHeader";
import { TrackLane } from "./TrackLane";
import { useTimelineShortcuts } from "./useTimelineShortcuts";

const WHEEL_ZOOM_FACTOR = 1.15;
const NO_CLIPS: readonly Clip[] = [];

/**
 * Horizontal window (pixels) whose clips are rendered: the visible area plus
 * one viewport either side, quantised so scrolling within it causes no render.
 */
function useRenderWindow(el: HTMLDivElement | null) {
  const [win, setWin] = useState({ from: 0, to: 4000, viewportWidth: 1200 });
  useEffect(() => {
    if (!el) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const w = Math.max(200, el.clientWidth);
      const chunk = Math.floor(el.scrollLeft / w);
      const from = Math.max(0, (chunk - 1) * w);
      const to = (chunk + 3) * w;
      setWin((cur) => (cur.from === from && cur.to === to && cur.viewportWidth === w ? cur : { from, to, viewportWidth: w }));
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    const ro = new ResizeObserver(onScroll);
    ro.observe(el);
    el.addEventListener("scroll", onScroll, { passive: true });
    update();
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      el.removeEventListener("scroll", onScroll);
    };
  }, [el]);
  return win;
}

/**
 * While playing, pages the timeline so the playhead stays visible (like
 * turning a page, rather than scrolling every frame).
 */
function useFollowPlayhead(el: HTMLDivElement | null) {
  const playing = usePlaybackStore((s) => s.playing);
  useEffect(() => {
    if (!el || !playing) return;
    return useTimelineStore.subscribe((s, prev) => {
      if (s.playhead === prev.playhead) return;
      const x = s.playhead * pxPerTick(s.pxPerSecond);
      const visible = el.clientWidth - TRACK_HEADER_WIDTH;
      if (x < el.scrollLeft || x > el.scrollLeft + visible - 24) el.scrollLeft = Math.max(0, x - 24);
    });
  }, [el, playing]);
}

export const TimelinePanel = memo(function TimelinePanel() {
  const project = useDisplayProject();
  const pxPerSecond = useTimelineStore((s) => s.pxPerSecond);
  const selectedTrackId = useSelectionStore((s) => (s.selection?.kind === "track" ? s.selection.id : null));
  const selectedIds = useSelectedClipIds();
  const assetsList = useMediaStore((s) => s.assets);
  useTimelineShortcuts();

  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const scrollRef = useCallback((el: HTMLDivElement | null) => {
    setScrollEl(el);
    registerViewport(el);
  }, []);
  const win = useRenderWindow(scrollEl);
  useFollowPlayhead(scrollEl);

  const ppt = pxPerTick(pxPerSecond);
  const duration = projectDuration(project);
  const contentSeconds = Math.max(
    MIN_CONTENT_SECONDS,
    ticksToSeconds(duration) + TAIL_SECONDS,
    (win.viewportWidth - TRACK_HEADER_WIDTH) / pxPerSecond,
  );
  const contentWidth = Math.ceil(contentSeconds * pxPerSecond);
  const gridPx = majorIntervalFor(pxPerSecond) * pxPerSecond;

  // Lanes get only the clips inside the render window.
  const fromTick = Math.max(0, win.from - TRACK_HEADER_WIDTH) / ppt;
  const toTick = win.to / ppt;
  const clipsByTrack = useMemo(() => {
    const map = new Map<string, Clip[]>();
    const counts = new Map<string, number>();
    for (const c of Object.values(project.clips)) {
      counts.set(c.trackId, (counts.get(c.trackId) ?? 0) + 1);
      if (c.start >= toTick || clipEnd(c) <= fromTick) continue;
      const list = map.get(c.trackId);
      if (list) list.push(c);
      else map.set(c.trackId, [c]);
    }
    return { map, counts };
  }, [project.clips, fromTick, toTick]);

  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const assets = useMemo(() => new Map<number, MediaAsset>(assetsList.map((a) => [a.id, a])), [assetsList]);

  // Ctrl + wheel zooms around the pointer. Needs a non-passive listener.
  const anchorRef = useRef<{ seconds: number; offset: number } | null>(null);
  useEffect(() => {
    if (!scrollEl) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const { pxPerSecond: current, setZoom } = useTimelineStore.getState();
      const offset = e.clientX - scrollEl.getBoundingClientRect().left - TRACK_HEADER_WIDTH;
      anchorRef.current = { seconds: (scrollEl.scrollLeft + offset) / current, offset };
      setZoom(e.deltaY < 0 ? current * WHEEL_ZOOM_FACTOR : current / WHEEL_ZOOM_FACTOR);
    };
    scrollEl.addEventListener("wheel", onWheel, { passive: false });
    return () => scrollEl.removeEventListener("wheel", onWheel);
  }, [scrollEl]);
  // After a wheel zoom, keep the time under the pointer in place.
  useEffect(() => {
    const a = anchorRef.current;
    if (!a || !scrollEl) return;
    anchorRef.current = null;
    scrollEl.scrollLeft = Math.max(0, a.seconds * pxPerSecond - a.offset);
  }, [pxPerSecond, scrollEl]);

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
              width={contentWidth}
              fromSeconds={fromTick / TICKS_PER_SECOND}
              toSeconds={Math.min(contentSeconds, toTick / TICKS_PER_SECOND)}
            />
          </div>

          {project.tracks.map((track) => (
            <div key={track.id} className="flex">
              <TrackHeader
                track={track}
                selected={track.id === selectedTrackId}
                clipCount={clipsByTrack.counts.get(track.id) ?? 0}
              />
              <TrackLane
                track={track}
                clips={clipsByTrack.map.get(track.id) ?? NO_CLIPS}
                ppt={ppt}
                width={contentWidth}
                gridPx={gridPx}
                selected={selected}
                assets={assets}
              />
            </div>
          ))}

          {/* Below the last track: drop media here to create a new track. */}
          <div className="flex" style={{ height: NEW_TRACK_ZONE_PX }}>
            <div className="sticky left-0 z-30 shrink-0 border-r border-border bg-panel" style={{ width: TRACK_HEADER_WIDTH }} />
            <div
              className="flex-1 text-2xs text-fg-subtle"
              onPointerDown={beginLanePointer}
            >
              {project.tracks.length > 0 && Object.keys(project.clips).length === 0 && (
                <p className="sticky left-0 inline-block px-3 py-2">
                  Drag media from the library onto a track, or drop it here to create a new track.
                </p>
              )}
            </div>
          </div>

          {project.tracks.length === 0 && (
            <div className="sticky left-0 w-[480px]">
              <EmptyState icon="plus" title="No tracks" description="Add a track from the toolbar, or drop media above." />
            </div>
          )}

          <SnapGuide />
          <MarqueeBox />
          <Playhead />
        </div>
      </ScrollArea>
    </Panel>
  );
});
