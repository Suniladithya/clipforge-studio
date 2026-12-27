import type { ReactNode } from "react";
import { Splitter } from "@/components/ui";
import { LAYOUT_LIMITS, useLayoutStore } from "@/store/layoutStore";

interface EditorLayoutProps {
  topBar: ReactNode;
  left: ReactNode;
  center: ReactNode;
  right: ReactNode;
  bottom: ReactNode;
  statusBar: ReactNode;
}

/**
 * Five-region editor workspace with resizable side panels and timeline.
 * Regions are passed in as (memoised) elements so resizing re-renders only this shell.
 */
export function EditorLayout({ topBar, left, center, right, bottom, statusBar }: EditorLayoutProps) {
  const leftWidth = useLayoutStore((s) => s.leftWidth);
  const rightWidth = useLayoutStore((s) => s.rightWidth);
  const timelineHeight = useLayoutStore((s) => s.timelineHeight);
  const setLeftWidth = useLayoutStore((s) => s.setLeftWidth);
  const setRightWidth = useLayoutStore((s) => s.setRightWidth);
  const setTimelineHeight = useLayoutStore((s) => s.setTimelineHeight);

  return (
    <div className="flex h-full flex-col">
      {topBar}

      <main className="flex min-h-0 flex-1 flex-col px-1.5 pb-1.5">
        <div className="flex min-h-[200px] flex-1">
          <div className="min-w-0" style={{ flex: `0 1 ${leftWidth}px`, minWidth: LAYOUT_LIMITS.left.min }}>
            {left}
          </div>
          <Splitter
            orientation="vertical"
            label="Resize media library"
            value={leftWidth}
            min={LAYOUT_LIMITS.left.min}
            max={LAYOUT_LIMITS.left.max}
            defaultValue={LAYOUT_LIMITS.left.initial}
            onChange={setLeftWidth}
          />
          <div className="min-w-[320px] flex-1">{center}</div>
          <Splitter
            orientation="vertical"
            label="Resize properties inspector"
            value={rightWidth}
            min={LAYOUT_LIMITS.right.min}
            max={LAYOUT_LIMITS.right.max}
            defaultValue={LAYOUT_LIMITS.right.initial}
            onChange={setRightWidth}
            invert
          />
          <div className="min-w-0" style={{ flex: `0 1 ${rightWidth}px`, minWidth: LAYOUT_LIMITS.right.min }}>
            {right}
          </div>
        </div>

        <Splitter
          orientation="horizontal"
          label="Resize timeline"
          value={timelineHeight}
          min={LAYOUT_LIMITS.timeline.min}
          max={LAYOUT_LIMITS.timeline.max}
          defaultValue={LAYOUT_LIMITS.timeline.initial}
          onChange={setTimelineHeight}
          invert
        />

        <div
          className="min-h-0"
          style={{ flex: `0 1 ${timelineHeight}px`, minHeight: LAYOUT_LIMITS.timeline.min }}
        >
          {bottom}
        </div>
      </main>

      {statusBar}
    </div>
  );
}
