import { useState } from "react";
import { Button, IconButton, Select } from "@/components/ui";
import { EFFECTS, makeEffect } from "@/effects/registry";
import { useProjectStore } from "@/store/projectStore";
import {
  addEffectCommand,
  moveEffectCommand,
  removeEffectCommand,
  setEffectEnabledCommand,
  setTransitionCommand,
} from "@/timeline/commands";
import {
  type Clip,
  DIRECTIONS,
  type Direction,
  EFFECT_TYPES,
  type Effect,
  type EffectType,
  TRANSITION_TYPES,
  type Transition,
  type TransitionType,
} from "@/timeline/model";
import { newId } from "@/timeline/operations";
import { TICKS_PER_SECOND } from "@/timeline/time";
import { cn } from "@/lib/cn";
import { InspectorSection } from "../InspectorSection";
import { ParamControl } from "./ParamControl";
import { ValueSlider } from "./inputs";

/** One effect from the registry: header (enable, reorder, remove) and its parameters. */
export function EffectCard({ clip, effect, index, count, locked }: { clip: Clip; effect: Effect; index: number; count: number; locked: boolean }) {
  const execute = useProjectStore((s) => s.execute);
  const spec = EFFECTS[effect.type];
  return (
    <div className={cn("rounded-md border border-border bg-panel-raised", !effect.enabled && "opacity-60")} data-effect={effect.type}>
      <div className="flex items-center gap-1 border-b border-border px-2 py-1">
        <IconButton
          size="xs"
          icon="power"
          label={effect.enabled ? `Disable ${spec.label}` : `Enable ${spec.label}`}
          pressed={effect.enabled}
          disabled={locked}
          onClick={() => execute(setEffectEnabledCommand(clip.id, effect.id, !effect.enabled))}
        />
        <span className="flex-1 truncate text-xs font-medium text-fg" title={spec.description}>
          {spec.label}
        </span>
        <IconButton size="xs" icon="chevronUp" label="Move up" disabled={locked || index === 0} onClick={() => execute(moveEffectCommand(clip.id, effect.id, -1))} />
        <IconButton size="xs" icon="chevronDown" label="Move down" disabled={locked || index === count - 1} onClick={() => execute(moveEffectCommand(clip.id, effect.id, 1))} />
        <IconButton size="xs" icon="x" label={`Remove ${spec.label}`} disabled={locked} onClick={() => execute(removeEffectCommand(clip.id, effect.id))} />
      </div>
      <div className="flex flex-col gap-2.5 px-2 py-2">
        {Object.entries(spec.params).map(([name, p]) => (
          <ParamControl key={name} clip={clip} target={{ effectId: effect.id, param: name }} spec={p} disabled={locked || !effect.enabled} />
        ))}
      </div>
    </div>
  );
}

export function EffectsSection({ clip, locked }: { clip: Clip; locked: boolean }) {
  const execute = useProjectStore((s) => s.execute);
  const [type, setType] = useState<EffectType>("blur");
  return (
    <InspectorSection title="Effects">
      <div className="flex gap-2">
        <div className="flex-1">
          <Select<EffectType>
            aria-label="Effect type"
            title={EFFECTS[type].description}
            disabled={locked}
            className="h-7 text-xs"
            value={type}
            options={EFFECT_TYPES.map((t) => ({ value: t, label: EFFECTS[t].label }))}
            onValueChange={setType}
          />
        </div>
        <Button size="sm" icon="plus" disabled={locked} onClick={() => execute(addEffectCommand(clip.id, makeEffect(type, newId()), EFFECTS[type].label))}>
          Add effect
        </Button>
      </div>
      {clip.effects.length === 0 && <p className="text-2xs text-fg-subtle">No effects. Effects are applied in list order.</p>}
      {clip.effects.map((e, i) => (
        <EffectCard key={e.id} clip={clip} effect={e} index={i} count={clip.effects.length} locked={locked} />
      ))}
    </InspectorSection>
  );
}

const TRANSITION_LABEL: Record<TransitionType, string> = { fade: "Fade", dissolve: "Dissolve", slide: "Slide", zoom: "Zoom", wipe: "Wipe" };
const DIRECTION_LABEL: Record<Direction, string> = { left: "Left", right: "Right", up: "Up", down: "Down" };

function TransitionControl({ clip, edge, locked }: { clip: Clip; edge: "in" | "out"; locked: boolean }) {
  const execute = useProjectStore((s) => s.execute);
  const fps = useProjectStore((s) => s.project.settings.frameRate);
  const value = edge === "in" ? clip.transitionIn : clip.transitionOut;
  const set = (t: Transition | null) => execute(setTransitionCommand(clip.id, edge, t));
  const maxSec = clip.duration / TICKS_PER_SECOND;
  return (
    <div className="flex flex-col gap-1.5" data-transition={edge}>
      <div className="flex items-center gap-2">
        <span className="w-10 text-xs text-fg-muted">{edge === "in" ? "In" : "Out"}</span>
        <div className="flex-1">
          <Select<TransitionType | "none">
            aria-label={`Transition ${edge}`}
            disabled={locked}
            className="h-7 text-xs"
            value={value?.type ?? "none"}
            options={[{ value: "none", label: "None" }, ...TRANSITION_TYPES.map((t) => ({ value: t, label: TRANSITION_LABEL[t] }))]}
            onValueChange={(type) =>
              set(type === "none" ? null : { id: value?.id ?? newId(), type, duration: value?.duration ?? Math.round(0.5 * TICKS_PER_SECOND), direction: value?.direction ?? "left" })
            }
          />
        </div>
        {value && (value.type === "slide" || value.type === "wipe") && (
          <div className="w-20">
            <Select<Direction>
              aria-label={`Transition ${edge} direction`}
              disabled={locked}
              className="h-7 text-xs"
              value={value.direction}
              options={DIRECTIONS.map((d) => ({ value: d, label: DIRECTION_LABEL[d] }))}
              onValueChange={(direction) => set({ ...value, direction })}
            />
          </div>
        )}
      </div>
      {value && (
        <ValueSlider
          label={`${edge === "in" ? "In" : "Out"} duration`}
          value={value.duration / TICKS_PER_SECOND}
          spec={{ min: 1 / fps, max: Math.max(1 / fps, maxSec), step: 1 / fps, scale: 1, unit: " s" }}
          disabled={locked}
          onChange={(s) => set({ ...value, duration: Math.round(s * TICKS_PER_SECOND) })}
        />
      )}
    </div>
  );
}

export function TransitionsSection({ clip, locked }: { clip: Clip; locked: boolean }) {
  return (
    <InspectorSection title="Transitions">
      <TransitionControl clip={clip} edge="in" locked={locked} />
      <TransitionControl clip={clip} edge="out" locked={locked} />
      <p className="text-2xs text-fg-subtle">
        An in-transition on a clip that directly follows another on the same track blends from that clip (it continues past its end); otherwise it blends from the tracks below.
      </p>
    </InspectorSection>
  );
}
