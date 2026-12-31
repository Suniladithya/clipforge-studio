import { memo, useEffect, useMemo, useRef, useState } from "react";
import { openContextMenu } from "@/components/ui";
import { formatRulerLabel } from "@/lib/time";
import { useProjectStore } from "@/store/projectStore";
import { pxPerTick, useTimelineStore } from "@/store/timelineStore";
import { removeMarkersCommand, updateMarkerCommand } from "@/timeline/commands";
import { MARKER_COLORS, type Marker } from "@/timeline/model";
import { snapToFrame } from "@/timeline/time";
import { RULER_HEIGHT, majorIntervalFor } from "./constants";
import { clientToContent } from "./geometry";
import { startPointerDrag } from "./pointerDrag";

interface TimeRulerProps {
  pxPerSecond: number;
  width: number;
  /** Visible window in seconds; only labels inside it are rendered. */
  fromSeconds: number;
  toSeconds: number;
}

/**
 * Time ruler. Minor ticks are a CSS gradient (no DOM nodes) and only the
 * labelled ticks in the visible window are elements. Click or drag to seek.
 */
export const TimeRuler = memo(function TimeRuler({ pxPerSecond, width, fromSeconds, toSeconds }: TimeRulerProps) {
  const major = majorIntervalFor(pxPerSecond);
  const majorPx = major * pxPerSecond;

  const labels = useMemo(() => {
    const out: number[] = [];
    for (let t = Math.max(0, Math.floor(fromSeconds / major) * major); t <= toSeconds; t += major) out.push(t);
    return out;
  }, [fromSeconds, toSeconds, major]);

  const seek = (clientX: number, clientY: number) => {
    const pos = clientToContent(clientX, clientY);
    const { setPlayhead, pxPerSecond: pps } = useTimelineStore.getState();
    if (pos) setPlayhead(Math.max(0, pos.x) / pxPerTick(pps));
  };

  return (
    <div
      aria-label="Time ruler: click or drag to move the playhead"
      className="relative shrink-0 cursor-pointer border-b border-border bg-panel-raised"
      style={{
        width,
        height: RULER_HEIGHT,
        backgroundImage: `repeating-linear-gradient(to right, var(--color-border-strong) 0 1px, transparent 1px ${majorPx / 5}px)`,
        backgroundSize: `100% 6px`,
        backgroundPosition: "bottom left",
        backgroundRepeat: "no-repeat",
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        seek(e.clientX, e.clientY);
        startPointerDrag(e, { onMove: (p) => seek(p.clientX, p.clientY), onEnd: () => {} }, { threshold: 0 });
      }}
    >
      {labels.map((t) => (
        <div key={t} className="absolute top-0 bottom-0 border-l border-fg-subtle/60" style={{ left: t * pxPerSecond }}>
          <span className="absolute top-1 left-1 font-mono text-[10px] text-fg-subtle">{formatRulerLabel(t)}</span>
        </div>
      ))}
      <MarkerFlags pxPerSecond={pxPerSecond} />
    </div>
  );
});

const COLOR_NAMES: Record<(typeof MARKER_COLORS)[number], string> = {
  "#f5a524": "Amber",
  "#e5484d": "Red",
  "#30a46c": "Green",
  "#3e8ef7": "Blue",
  "#8e4ec6": "Purple",
  "#e9e9ec": "White",
};

/**
 * Markers on the ruler: click to move the playhead there, drag to move,
 * double-click to rename, right-click for colour and delete.
 */
function MarkerFlags({ pxPerSecond }: { pxPerSecond: number }) {
  const markers = useProjectStore((s) => s.project.markers);
  const [drag, setDrag] = useState<{ id: string; time: number } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const ppt = pxPerTick(pxPerSecond);
  return (
    <>
      {markers.map((m) => (
        <MarkerFlag
          key={m.id}
          marker={m}
          x={(drag?.id === m.id ? drag.time : m.time) * ppt}
          editing={editing === m.id}
          onEdit={(on) => setEditing(on ? m.id : null)}
          onDrag={(time) => setDrag(time === null ? null : { id: m.id, time })}
        />
      ))}
    </>
  );
}

function MarkerFlag({
  marker,
  x,
  editing,
  onEdit,
  onDrag,
}: {
  marker: Marker;
  x: number;
  editing: boolean;
  onEdit: (on: boolean) => void;
  onDrag: (time: number | null) => void;
}) {
  const execute = useProjectStore((s) => s.execute);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);

  const timeAt = (clientX: number, startX: number) => {
    const { pxPerSecond } = useTimelineStore.getState();
    const fps = useProjectStore.getState().project.settings.frameRate;
    return Math.max(0, snapToFrame(marker.time + (clientX - startX) / pxPerTick(pxPerSecond), fps));
  };

  return (
    <div
      className="group absolute top-0 z-10 flex h-full items-end"
      style={{ left: x }}
      onPointerDown={(e) => {
        if (e.button !== 0 || editing) return;
        e.stopPropagation();
        const startX = e.clientX;
        let last = marker.time;
        startPointerDrag(
          e,
          {
            onMove: (p) => {
              last = timeAt(p.clientX, startX);
              onDrag(last);
            },
            onEnd: (committed, moved) => {
              onDrag(null);
              if (!moved) useTimelineStore.getState().setPlayhead(marker.time);
              else if (committed && last !== marker.time) execute(updateMarkerCommand(marker.id, { time: last }, "Move marker"));
            },
          },
          { threshold: 3 },
        );
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onEdit(true);
      }}
      onContextMenu={(e) =>
        openContextMenu(e, [
          { label: "Rename…", onSelect: () => onEdit(true) },
          { label: "Go to marker", onSelect: () => useTimelineStore.getState().setPlayhead(marker.time) },
          "separator",
          ...MARKER_COLORS.map((color) => ({
            label: `${COLOR_NAMES[color]}${color === marker.color ? "  ✓" : ""}`,
            onSelect: () => execute(updateMarkerCommand(marker.id, { color }, "Change marker colour")),
          })),
          "separator",
          { label: "Delete marker", icon: "trash", danger: true, onSelect: () => execute(removeMarkersCommand([marker.id])) },
        ])
      }
      title={`${marker.label} — click: go to · drag: move · double-click: rename`}
    >
      <div className="h-full w-px" style={{ backgroundColor: marker.color }} />
      <div
        className="-ml-px flex h-3.5 cursor-grab items-center rounded-r-sm px-1 text-[10px] leading-none font-medium text-black/80 active:cursor-grabbing"
        style={{ backgroundColor: marker.color }}
      >
        {editing ? (
          <input
            ref={input}
            defaultValue={marker.label}
            maxLength={200}
            aria-label="Marker name"
            className="w-28 bg-transparent text-[10px] text-black outline-none"
            onPointerDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                e.currentTarget.value = marker.label;
                e.currentTarget.blur();
              }
            }}
            onBlur={(e) => {
              const label = e.currentTarget.value.trim();
              if (label && label !== marker.label) execute(updateMarkerCommand(marker.id, { label }, "Rename marker"));
              onEdit(false);
            }}
          />
        ) : (
          <span className="max-w-32 truncate">{marker.label}</span>
        )}
      </div>
    </div>
  );
}
