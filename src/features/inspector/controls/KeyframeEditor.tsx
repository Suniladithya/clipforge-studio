import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Button, IconButton, Select } from "@/components/ui";
import { EFFECTS } from "@/effects/registry";
import { useProjectStore } from "@/store/projectStore";
import { useTimelineStore } from "@/store/timelineStore";
import {
  moveKeyframeCommand,
  removeKeyframeCommand,
  setKeyframeEasingCommand,
  setKeyframeValueCommand,
  toggleKeyframeCommand,
} from "@/timeline/commands";
import { type Clip, clipEnd, EASINGS, type EasingCurve } from "@/timeline/model";
import { getAnimated, type ParamTarget } from "@/timeline/operations";
import { ANIMATABLE_PARAMS, CLIP_PARAMS, type ParamSpec } from "@/timeline/params";
import { formatTicksTimecode } from "@/timeline/time";
import { cn } from "@/lib/cn";
import { InspectorSection } from "../InspectorSection";
import { NumberInput } from "./ParamControl";

interface Row {
  key: string;
  label: string;
  target: ParamTarget;
  spec: ParamSpec;
}

const EASING_LABEL: Record<EasingCurve, string> = {
  linear: "Linear",
  easeIn: "Ease in",
  easeOut: "Ease out",
  easeInOut: "Ease in-out",
  hold: "Hold",
};

/** Every parameter of the clip that can be keyframed (audio-only clips: volume only). */
function rowsFor(clip: Clip): Row[] {
  const rows: Row[] = [];
  const params = clip.kind === "audio" ? (["volume"] as const) : ANIMATABLE_PARAMS.filter((p) => p !== "volume" || clip.kind === "video");
  for (const p of params) rows.push({ key: p, label: CLIP_PARAMS[p].label, target: { param: p }, spec: CLIP_PARAMS[p] });
  for (const e of clip.effects) {
    for (const [name, spec] of Object.entries(EFFECTS[e.type].params)) {
      rows.push({ key: `${e.id}.${name}`, label: `${EFFECTS[e.type].label} ${spec.label.toLowerCase()}`, target: { effectId: e.id, param: name }, spec });
    }
  }
  return rows;
}

/**
 * Keyframe editor: one lane per animated parameter across the clip's length.
 * Click a lane to move the playhead, click a keyframe to select it, drag it
 * to retime it; edit its value and easing below.
 */
export function KeyframeEditor({ clip, locked }: { clip: Clip; locked: boolean }) {
  const execute = useProjectStore((s) => s.execute);
  const fps = useProjectStore((s) => s.project.settings.frameRate);
  const playhead = useTimelineStore((s) => s.playhead);
  const [toAnimate, setToAnimate] = useState("");
  const [selected, setSelected] = useState<{ key: string; index: number } | null>(null);
  const [drag, setDrag] = useState<{ key: string; index: number; time: number; moved: boolean } | null>(null);
  const laneRef = useRef<HTMLDivElement | null>(null);

  const all = rowsFor(clip);
  const animated = all.filter((r) => getAnimated(clip, r.target).keyframes.length > 0);
  const addable = all.filter((r) => getAnimated(clip, r.target).keyframes.length === 0);
  const inside = playhead >= clip.start && playhead < clipEnd(clip);
  const u = playhead - clip.start;
  const pct = (t: number) => `${(Math.min(clip.duration, Math.max(0, t)) / clip.duration) * 100}%`;

  const timeAt = (clientX: number) => {
    const r = laneRef.current?.getBoundingClientRect();
    if (!r || r.width <= 0) return 0;
    return Math.round(((clientX - r.left) / r.width) * clip.duration);
  };

  const onKeyDown = (row: Row, index: number, time: number) => (e: ReactPointerEvent) => {
    e.stopPropagation();
    if (locked) {
      setSelected({ key: row.key, index });
      return;
    }
    (e.target as Element).setPointerCapture(e.pointerId);
    setDrag({ key: row.key, index, time, moved: false });
  };
  const onKeyMove = (e: ReactPointerEvent) => {
    if (!drag) return;
    const t = timeAt(e.clientX);
    if (t !== drag.time) setDrag({ ...drag, time: t, moved: true });
  };
  const onKeyUp = (row: Row) => () => {
    if (!drag) return;
    if (drag.moved) {
      execute(moveKeyframeCommand(clip.id, row.target, drag.index, drag.time));
      // Re-find the moved keyframe (order may change).
      const ks = getAnimated(useProjectStore.getState().project.clips[clip.id] ?? clip, row.target).keyframes;
      const i = ks.reduce((best, k, j) => (Math.abs(k.time - drag.time) < Math.abs((ks[best]?.time ?? 0) - drag.time) ? j : best), 0);
      setSelected({ key: row.key, index: i });
    } else {
      setSelected({ key: row.key, index: drag.index });
    }
    setDrag(null);
  };

  const sel = selected ? animated.find((r) => r.key === selected.key) : undefined;
  const selKey = sel ? getAnimated(clip, sel.target).keyframes[selected?.index ?? -1] : undefined;

  return (
    <InspectorSection title="Keyframes">
      <div className="flex items-center gap-2">
        <div className="flex-1">
          <Select<string>
            aria-label="Parameter to animate"
            disabled={locked || addable.length === 0}
            className="h-7 text-xs"
            value={addable.some((r) => r.key === toAnimate) ? toAnimate : (addable[0]?.key ?? "")}
            options={addable.length ? addable.map((r) => ({ value: r.key, label: r.label })) : [{ value: "", label: "Everything is animated" }]}
            onValueChange={setToAnimate}
          />
        </div>
        <Button
          size="sm"
          icon="diamond"
          title={inside ? "Add a keyframe at the playhead" : "Move the playhead over the clip first"}
          disabled={locked || !inside || addable.length === 0}
          onClick={() => {
            const row = addable.find((r) => r.key === toAnimate) ?? addable[0];
            if (row) execute(toggleKeyframeCommand(clip.id, row.target, playhead));
          }}
        >
          Animate
        </Button>
      </div>

      {animated.length === 0 ? (
        <p className="text-2xs text-fg-subtle">
          No animation yet. Pick a parameter above, or use the ◇ button next to any slider, to add a keyframe at the playhead. Changing a value
          while it is animated adds or updates the keyframe at the playhead.
        </p>
      ) : (
        <div className="flex flex-col gap-1" data-testid="keyframe-editor">
          {animated.map((row, ri) => {
            const ks = getAnimated(clip, row.target).keyframes;
            return (
              <div key={row.key} className="flex items-center gap-2">
                <span className="w-24 truncate text-2xs text-fg-muted" title={row.label}>
                  {row.label}
                </span>
                <div
                  ref={ri === 0 ? laneRef : undefined}
                  className="relative h-5 flex-1 cursor-pointer rounded bg-surface"
                  onPointerDown={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    useTimelineStore.getState().setPlayhead(clip.start + Math.round(((e.clientX - r.left) / r.width) * clip.duration));
                  }}
                >
                  <div className="absolute inset-x-0 top-1/2 h-px bg-border-strong" />
                  {inside && <div className="pointer-events-none absolute inset-y-0 w-px bg-playhead" style={{ left: pct(u) }} />}
                  {ks.map((k, i) => {
                    const dragging = drag?.key === row.key && drag.index === i;
                    const isSel = selected?.key === row.key && selected.index === i;
                    return (
                      <button
                        key={i}
                        type="button"
                        aria-label={`${row.label} keyframe ${i + 1} at ${formatTicksTimecode(k.time, fps)}`}
                        data-keyframe={`${row.key}:${i}`}
                        className={cn(
                          "absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 border",
                          isSel || dragging ? "border-white bg-accent" : "border-accent bg-panel hover:bg-accent/50",
                          k.easing === "hold" && "rounded-none",
                        )}
                        style={{ left: pct(dragging ? drag.time : k.time) }}
                        onPointerDown={onKeyDown(row, i, k.time)}
                        onPointerMove={onKeyMove}
                        onPointerUp={onKeyUp(row)}
                        onDoubleClick={() => useTimelineStore.getState().setPlayhead(clip.start + k.time)}
                      />
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {sel && selKey && selected && (
        <div className="flex flex-col gap-2 rounded-md border border-border bg-panel-raised p-2" data-testid="keyframe-details">
          <div className="flex items-center gap-1">
            <span className="flex-1 truncate text-xs font-medium text-fg">{sel.label}</span>
            <span className="font-mono text-2xs text-fg-subtle">{formatTicksTimecode(selKey.time, fps)}</span>
            <IconButton size="xs" icon="play" label="Go to keyframe" onClick={() => useTimelineStore.getState().setPlayhead(clip.start + selKey.time)} />
          </div>
          <div className="flex items-center gap-2">
            <span className="flex-1 text-xs text-fg-muted">Value</span>
            <NumberInput
              label="Keyframe value"
              value={selKey.value}
              spec={sel.spec}
              disabled={locked}
              onCommit={(v) => execute(setKeyframeValueCommand(clip.id, sel.target, selected.index, v))}
            />
          </div>
          <div className="flex items-center gap-2">
            <span className="flex-1 text-xs text-fg-muted">Easing to next</span>
            <div className="w-32">
              <Select<EasingCurve>
                aria-label="Keyframe easing"
                disabled={locked}
                className="h-7 text-xs"
                value={selKey.easing}
                options={EASINGS.map((e) => ({ value: e, label: EASING_LABEL[e] }))}
                onValueChange={(e) => execute(setKeyframeEasingCommand(clip.id, sel.target, selected.index, e))}
              />
            </div>
          </div>
          <Button
            size="sm"
            variant="ghost"
            icon="trash"
            disabled={locked}
            onClick={() => {
              execute(removeKeyframeCommand(clip.id, sel.target, selected.index));
              setSelected(null);
            }}
          >
            Delete keyframe
          </Button>
        </div>
      )}
    </InspectorSection>
  );
}
