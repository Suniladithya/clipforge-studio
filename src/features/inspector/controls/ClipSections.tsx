import { Button, IconButton, SegmentedControl } from "@/components/ui";
import { useMediaStore } from "@/store/mediaStore";
import { useProjectStore } from "@/store/projectStore";
import {
  setParamCommand,
  setReversedCommand,
  setSpeedCommand,
  setSpeedRampCommand,
  updateAudioCommand,
  updateClipPropsCommand,
} from "@/timeline/commands";
import { type Clip, type Crop, isMediaClip, type MediaClip } from "@/timeline/model";
import { NO_CROP } from "@/timeline/operations";
import { CLIP_PARAMS } from "@/timeline/params";
import { SPEED_LIMITS, sourceSpan } from "@/timeline/speed";
import { formatTicksTimecode, TICKS_PER_SECOND } from "@/timeline/time";
import { resolutionFor } from "@/types/project";
import { useTimelineStore } from "@/store/timelineStore";
import { InspectorSection } from "../InspectorSection";
import { ParamControl } from "./ParamControl";
import { Toggle, ValueSlider } from "./inputs";

const P = (param: keyof typeof CLIP_PARAMS) => ({ target: { param }, spec: CLIP_PARAMS[param] });

export function TransformSection({ clip, locked }: { clip: Clip; locked: boolean }) {
  const execute = useProjectStore((s) => s.execute);
  const aspect = useProjectStore((s) => s.project.settings.aspectRatio);
  const asset = useMediaStore((s) => (isMediaClip(clip) ? s.assets.find((a) => a.id === clip.assetId) : undefined));
  // "Fill": scale so the cropped picture covers the whole frame.
  const fillScale = (() => {
    if (!asset?.width || !asset.height) return null;
    const out = resolutionFor(aspect);
    const cw = asset.width * (1 - clip.crop.left - clip.crop.right);
    const ch = asset.height * (1 - clip.crop.top - clip.crop.bottom);
    return Math.max(out.width / cw, out.height / ch) / Math.min(out.width / cw, out.height / ch);
  })();
  const setScale = (v: number) =>
    execute(setParamCommand([clip.id], { param: "scale" }, v, useTimelineStore.getState().playhead, "Scale"));
  const setY = (v: number) =>
    execute(setParamCommand([clip.id], { param: "y" }, v, useTimelineStore.getState().playhead, "Position Y"));

  return (
    <InspectorSection title="Transform">
      <ParamControl clip={clip} disabled={locked} {...P("x")} />
      <ParamControl clip={clip} disabled={locked} {...P("y")} />
      {clip.kind === "text" && (
        <div className="flex gap-1.5">
          <Toggle label="Top" pressed={false} disabled={locked} onChange={() => setY(-0.35)} />
          <Toggle label="Middle" pressed={false} disabled={locked} onChange={() => setY(0)} />
          <Toggle label="Bottom" pressed={false} disabled={locked} onChange={() => setY(0.35)} />
        </div>
      )}
      <ParamControl clip={clip} disabled={locked} {...P("scale")} />
      {clip.kind !== "text" && (
        <div className="flex gap-1.5">
          <Toggle label="Fit" pressed={false} disabled={locked} onChange={() => setScale(1)} />
          <Toggle label="Fill frame" pressed={false} disabled={locked || fillScale === null} onChange={() => fillScale && setScale(fillScale)} />
        </div>
      )}
      <ParamControl clip={clip} disabled={locked} {...P("rotation")} />
      <ParamControl clip={clip} disabled={locked} {...P("opacity")} />
      <div className="flex items-center gap-1.5">
        <span className="flex-1 text-xs text-fg-muted">Flip</span>
        <IconButton
          icon="flipH"
          label="Flip horizontally"
          pressed={clip.flipH}
          disabled={locked}
          onClick={() => execute(updateClipPropsCommand([clip.id], { flipH: !clip.flipH }, "Flip horizontally"))}
        />
        <IconButton
          icon="flipV"
          label="Flip vertically"
          pressed={clip.flipV}
          disabled={locked}
          onClick={() => execute(updateClipPropsCommand([clip.id], { flipV: !clip.flipV }, "Flip vertically"))}
        />
      </div>
    </InspectorSection>
  );
}

const CROP_SPEC = { min: 0, max: 0.9, step: 0.005, scale: 100, unit: "%" };

export function CropSection({ clip, locked }: { clip: Clip; locked: boolean }) {
  const execute = useProjectStore((s) => s.execute);
  const set = (patch: Partial<Crop>) =>
    execute(updateClipPropsCommand([clip.id], { crop: { ...clip.crop, ...patch } }, "Crop"));
  const cropped = Object.values(clip.crop).some((v) => v > 0);
  return (
    <InspectorSection title="Crop">
      {(["left", "right", "top", "bottom"] as const).map((side) => (
        <ValueSlider
          key={side}
          label={side[0]!.toUpperCase() + side.slice(1)}
          value={clip.crop[side]}
          spec={CROP_SPEC}
          defaultValue={0}
          disabled={locked}
          onChange={(v) => set({ [side]: v })}
        />
      ))}
      <Button size="sm" variant="ghost" icon="reset" disabled={locked || !cropped} onClick={() => execute(updateClipPropsCommand([clip.id], { crop: NO_CROP }, "Reset crop"))}>
        Reset crop
      </Button>
    </InspectorSection>
  );
}

const ADJUSTMENTS = ["exposure", "brightness", "contrast", "saturation", "temperature", "tint"] as const;

export function AdjustSection({ clip, locked }: { clip: Clip; locked: boolean }) {
  return (
    <InspectorSection title="Adjust">
      {ADJUSTMENTS.map((p) => (
        <ParamControl key={p} clip={clip} disabled={locked} {...P(p)} />
      ))}
    </InspectorSection>
  );
}

export function AudioSection({ clip, locked }: { clip: MediaClip; locked: boolean }) {
  const execute = useProjectStore((s) => s.execute);
  const fps = useProjectStore((s) => s.project.settings.frameRate);
  const maxFade = clip.duration / TICKS_PER_SECOND;
  const fadeSpec = { min: 0, max: Math.max(0.1, maxFade), step: 1 / fps, scale: 1, unit: " s" };
  const set = (patch: Partial<MediaClip["audio"]>, label: string) => execute(updateAudioCommand([clip.id], patch, label));
  return (
    <InspectorSection title="Audio">
      <div className="flex items-center gap-2">
        <span className="flex-1 text-xs text-fg-muted">Clip audio</span>
        <Toggle
          label={clip.audio.muted ? "Muted" : "Mute"}
          pressed={clip.audio.muted}
          disabled={locked}
          onChange={(m) => set({ muted: m }, m ? "Mute clip" : "Unmute clip")}
        />
      </div>
      <ParamControl clip={clip} disabled={locked || clip.audio.muted} {...P("volume")} />
      <ValueSlider
        label="Fade in"
        value={clip.audio.fadeIn / TICKS_PER_SECOND}
        spec={fadeSpec}
        defaultValue={0}
        disabled={locked}
        onChange={(v) => set({ fadeIn: Math.round(v * TICKS_PER_SECOND) }, "Audio fade in")}
      />
      <ValueSlider
        label="Fade out"
        value={clip.audio.fadeOut / TICKS_PER_SECOND}
        spec={fadeSpec}
        defaultValue={0}
        disabled={locked}
        onChange={(v) => set({ fadeOut: Math.round(v * TICKS_PER_SECOND) }, "Audio fade out")}
      />
      <p className="text-2xs text-fg-subtle">Volume up to 200%. Trim audio by dragging the clip edges on the timeline.</p>
    </InspectorSection>
  );
}

type SpeedMode = "Constant" | "Ramp";
const SPEED_SPEC = { min: SPEED_LIMITS.min, max: SPEED_LIMITS.max, step: 0.05, scale: 1, unit: "×" };

export function SpeedSection({ clip, locked }: { clip: MediaClip; locked: boolean }) {
  const execute = useProjectStore((s) => s.execute);
  const fps = useProjectStore((s) => s.project.settings.frameRate);
  const speed = clip.params.speed;
  const ramp = speed && speed.keyframes.length >= 2 ? speed.keyframes : null;
  const mode: SpeedMode = ramp ? "Ramp" : "Constant";
  const constant = speed && !ramp ? speed.value : 1;
  const from = ramp?.[0]?.value ?? constant;
  const to = ramp?.at(-1)?.value ?? constant;
  const reverseStatus = useMediaStore((s) => s.assets.find((a) => a.id === clip.assetId)?.reverseStatus);
  const reverseProgress = useMediaStore((s) => s.proxyProgress[clip.assetId]);
  return (
    <InspectorSection title="Speed">
      <div className="flex items-center justify-between gap-2">
        <Toggle
          label="Reverse"
          pressed={clip.reversed}
          disabled={locked}
          onChange={(on) => execute(setReversedCommand([clip.id], on))}
        />
        {clip.reversed && reverseStatus !== "ready" && (
          <span className="text-2xs text-fg-subtle" role="status">
            {reverseStatus === "error"
              ? "Reversed preview failed; export still works"
              : `Preparing reversed preview${reverseProgress !== undefined && reverseStatus === "processing" ? ` ${Math.round(reverseProgress * 100)}%` : "…"}`}
          </span>
        )}
      </div>
      <SegmentedControl<SpeedMode>
        label="Speed mode"
        size="sm"
        value={mode}
        options={["Constant", "Ramp"]}
        onValueChange={(m) => {
          if (locked || m === mode) return;
          if (m === "Ramp") execute(setSpeedRampCommand(clip.id, constant, Math.min(SPEED_LIMITS.max, constant * 2)));
          else execute(setSpeedCommand(clip.id, from));
        }}
      />
      {mode === "Constant" ? (
        <>
          <ValueSlider label="Speed" value={constant} spec={SPEED_SPEC} defaultValue={1} disabled={locked} onChange={(v) => execute(setSpeedCommand(clip.id, v))} />
          <div className="flex gap-1.5">
            {[0.25, 0.5, 1, 1.5, 2, 4].map((v) => (
              <Toggle key={v} label={`${v}×`} pressed={constant === v} disabled={locked} onChange={() => execute(setSpeedCommand(clip.id, v))} />
            ))}
          </div>
          <p className="text-2xs text-fg-subtle">The clip keeps its content and changes length; it cannot grow into the next clip.</p>
        </>
      ) : (
        <>
          <ValueSlider label="Start speed" value={from} spec={SPEED_SPEC} disabled={locked} onChange={(v) => execute(setSpeedRampCommand(clip.id, v, to))} />
          <ValueSlider label="End speed" value={to} spec={SPEED_SPEC} disabled={locked} onChange={(v) => execute(setSpeedRampCommand(clip.id, from, v))} />
          <p className="text-2xs text-fg-subtle">Speed changes linearly across the clip. The clip is shortened if the source runs out.</p>
        </>
      )}
      <div className="flex justify-between text-2xs text-fg-subtle">
        <span>Uses {formatTicksTimecode(Math.round(sourceSpan(clip)), fps)} of source</span>
        <span>Clip {formatTicksTimecode(clip.duration, fps)}</span>
      </div>
    </InspectorSection>
  );
}
