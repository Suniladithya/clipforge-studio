import { useEffect, useState } from "react";
import { IconButton, Slider } from "@/components/ui";
import { useProjectStore } from "@/store/projectStore";
import { useTimelineStore } from "@/store/timelineStore";
import { keyframeIndexAt, valueAt } from "@/timeline/animation";
import { clearKeyframesCommand, setParamCommand, toggleKeyframeCommand } from "@/timeline/commands";
import { clipEnd, type Clip } from "@/timeline/model";
import { clipTime, getAnimated, type ParamTarget } from "@/timeline/operations";
import type { ParamSpec } from "@/timeline/params";
import { ticksPerFrame } from "@/timeline/time";
import { cn } from "@/lib/cn";

const decimals = (spec: ParamSpec) => Math.max(0, Math.min(3, Math.ceil(-Math.log10(spec.step * spec.scale) - 1e-9)));

/** Number field showing value × scale; commits on Enter/blur. */
export function NumberInput({
  value,
  spec,
  onCommit,
  disabled,
  label,
}: {
  value: number;
  spec: ParamSpec;
  onCommit: (v: number) => void;
  disabled?: boolean | undefined;
  label: string;
}) {
  const shown = (value * spec.scale).toFixed(decimals(spec));
  const [draft, setDraft] = useState(shown);
  useEffect(() => setDraft(shown), [shown]);
  const commit = () => {
    const n = Number.parseFloat(draft);
    if (Number.isFinite(n)) onCommit(Math.min(spec.max, Math.max(spec.min, n / spec.scale)));
    else setDraft(shown);
  };
  return (
    <span className="flex items-center gap-0.5">
      <input
        aria-label={label}
        inputMode="decimal"
        disabled={disabled}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") setDraft(shown);
        }}
        className="h-5 w-14 rounded border border-transparent bg-transparent px-1 text-right font-mono text-2xs text-fg-muted hover:border-border focus:border-accent focus:text-fg focus:outline-none disabled:opacity-50"
      />
      {spec.unit && <span className="w-5 text-2xs text-fg-subtle">{spec.unit.trim()}</span>}
    </span>
  );
}

/**
 * One editable, keyframable parameter: label, numeric field, keyframe
 * navigation (previous / add-remove at playhead / next), reset, slider.
 * Works for built-in clip parameters and effect parameters alike.
 */
export function ParamControl({
  clip,
  target,
  spec,
  disabled,
  keyframes = true,
}: {
  clip: Clip;
  target: ParamTarget;
  spec: ParamSpec;
  disabled?: boolean | undefined;
  keyframes?: boolean;
}) {
  const execute = useProjectStore((s) => s.execute);
  const project = useProjectStore((s) => s.project);
  const av = getAnimated(clip, target);
  const animated = av.keyframes.length > 0;
  // Only animated values follow the playhead (static ones don't re-render during playback).
  const playhead = useTimelineStore((s) => (animated ? s.playhead : 0));
  const inside = useTimelineStore((s) => s.playhead >= clip.start && s.playhead < clipEnd(clip));
  const u = animated ? clipTime(project, clip, playhead) : 0;
  const value = valueAt(av, u);
  const tol = ticksPerFrame(project.settings.frameRate) / 2;
  const onKey = animated && keyframeIndexAt(av, u, tol) >= 0;
  const set = (v: number) => {
    const at = useTimelineStore.getState().playhead;
    execute(setParamCommand([clip.id], target, v, at, spec.label));
  };
  const seek = (dir: -1 | 1) => {
    const times = av.keyframes.map((k) => k.time + clip.start);
    const now = useTimelineStore.getState().playhead;
    const t = dir < 0 ? times.filter((x) => x < now - tol).at(-1) : times.find((x) => x > now + tol);
    if (t !== undefined) useTimelineStore.getState().setPlayhead(t);
  };

  return (
    <div className="flex flex-col gap-1" data-param={"effectId" in target ? `${target.effectId}.${target.param}` : target.param}>
      <div className="flex items-center gap-1">
        <span className={cn("flex-1 truncate text-xs", animated ? "text-accent" : "text-fg-muted")}>{spec.label}</span>
        <NumberInput label={spec.label} value={value} spec={spec} onCommit={set} disabled={disabled} />
        {keyframes && (
          <span className="flex items-center">
            <IconButton
              size="xs"
              icon="stepBack"
              label="Previous keyframe"
              disabled={!animated}
              onClick={() => seek(-1)}
            />
            <IconButton
              size="xs"
              icon={onKey ? "diamondFilled" : "diamond"}
              label={onKey ? "Remove keyframe at playhead" : "Add keyframe at playhead"}
              pressed={onKey}
              disabled={disabled || !inside}
              className={animated ? "text-accent" : undefined}
              onClick={() => execute(toggleKeyframeCommand(clip.id, target, useTimelineStore.getState().playhead))}
            />
            <IconButton size="xs" icon="stepForward" label="Next keyframe" disabled={!animated} onClick={() => seek(1)} />
          </span>
        )}
        <IconButton
          size="xs"
          icon="reset"
          label={animated ? "Remove animation" : "Reset"}
          disabled={disabled || (!animated && value === spec.default)}
          onClick={() =>
            animated
              ? execute(clearKeyframesCommand(clip.id, target, useTimelineStore.getState().playhead))
              : set(spec.default)
          }
        />
      </div>
      <Slider
        label={spec.label}
        min={spec.min}
        max={spec.max}
        step={spec.step}
        value={value}
        disabled={disabled}
        onValueChange={set}
        className="w-full"
      />
    </div>
  );
}
