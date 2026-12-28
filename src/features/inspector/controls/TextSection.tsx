import { SegmentedControl, Select } from "@/components/ui";
import { SYSTEM_FONTS } from "@/render/text";
import { useProjectStore } from "@/store/projectStore";
import { updateTextCommand } from "@/timeline/commands";
import { TEXT_ANIMATIONS, type TextAlign, type TextAnimation, type TextAnimationType, type TextClip, type TextStyle } from "@/timeline/model";
import { DEFAULT_TEXT_STYLE, TEXT_SIZE_LIMITS } from "@/timeline/operations";
import { TICKS_PER_SECOND } from "@/timeline/time";
import { InspectorSection } from "../InspectorSection";
import { ColorInput, Toggle, ValueSlider } from "./inputs";

const ANIM_LABEL: Record<TextAnimationType, string> = {
  none: "None",
  fade: "Fade",
  slideUp: "Slide",
  pop: "Pop",
  typewriter: "Typewriter",
};
const ALIGN_LABEL: Record<TextAlign, string> = { left: "Left", center: "Center", right: "Right" };

function AnimationRow({
  label,
  value,
  maxSeconds,
  disabled,
  onChange,
}: {
  label: string;
  value: TextAnimation;
  maxSeconds: number;
  disabled: boolean;
  onChange: (v: TextAnimation) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <span className="w-16 text-xs text-fg-muted">{label}</span>
        <div className="flex-1">
          <Select
            aria-label={`${label} animation`}
            disabled={disabled}
            className="h-7 text-xs"
            value={value.type}
            options={TEXT_ANIMATIONS.map((t) => ({ value: t, label: ANIM_LABEL[t] }))}
            onValueChange={(type) => onChange({ ...value, type })}
          />
        </div>
      </div>
      {value.type !== "none" && (
        <ValueSlider
          label={`${label} duration`}
          value={value.duration / TICKS_PER_SECOND}
          spec={{ min: 0.1, max: Math.max(0.1, maxSeconds), step: 0.05, scale: 1, unit: " s" }}
          disabled={disabled}
          onChange={(s) => onChange({ ...value, duration: Math.round(s * TICKS_PER_SECOND) })}
        />
      )}
    </div>
  );
}

export function TextSection({ clip, locked }: { clip: TextClip; locked: boolean }) {
  const execute = useProjectStore((s) => s.execute);
  const t = clip.text;
  const set = (patch: Partial<TextStyle>) => execute(updateTextCommand(clip.id, patch));
  const fonts = SYSTEM_FONTS.includes(t.fontFamily as (typeof SYSTEM_FONTS)[number]) ? SYSTEM_FONTS : [t.fontFamily, ...SYSTEM_FONTS];
  const half = clip.duration / 2 / TICKS_PER_SECOND;

  return (
    <>
      <InspectorSection title="Text">
        <textarea
          aria-label="Text content"
          rows={3}
          disabled={locked}
          value={t.content}
          onChange={(e) => set({ content: e.target.value })}
          className="w-full resize-y rounded-md border border-border bg-surface px-2 py-1.5 text-xs text-fg focus:border-accent focus:outline-none disabled:opacity-50"
        />
        <Select
          aria-label="Font family"
          disabled={locked}
          className="h-7 text-xs"
          value={t.fontFamily}
          options={fonts.map((f) => ({ value: f, label: f }))}
          onValueChange={(fontFamily) => set({ fontFamily })}
        />
        <ValueSlider
          label="Size"
          value={t.fontSize}
          spec={{ min: TEXT_SIZE_LIMITS.min, max: TEXT_SIZE_LIMITS.max, step: 1, scale: 1, unit: " px" }}
          defaultValue={DEFAULT_TEXT_STYLE.fontSize}
          disabled={locked}
          onChange={(fontSize) => set({ fontSize })}
        />
        <div className="flex items-center gap-1.5">
          <Toggle label="Bold" pressed={t.bold} disabled={locked} onChange={(bold) => set({ bold })} />
          <Toggle label="Italic" pressed={t.italic} disabled={locked} onChange={(italic) => set({ italic })} />
          <div className="ml-auto w-36">
            <SegmentedControl<TextAlign>
              label="Alignment"
              size="sm"
              value={t.align}
              options={["left", "center", "right"]}
              getLabel={(a) => ALIGN_LABEL[a]}
              onValueChange={(align) => !locked && set({ align })}
            />
          </div>
        </div>
        <ColorInput label="Colour" value={t.color} disabled={locked} onChange={(color) => set({ color })} />
      </InspectorSection>

      <InspectorSection title="Background">
        <div className="flex items-center gap-2">
          <Toggle
            label={t.background ? "On" : "Off"}
            pressed={t.background !== null}
            disabled={locked}
            onChange={(on) => set({ background: on ? "#000000b3" : null })}
          />
          {t.background && (
            <div className="flex-1">
              <ColorInput label="Box colour" alpha value={t.background} disabled={locked} onChange={(background) => set({ background })} />
            </div>
          )}
        </div>
      </InspectorSection>

      <InspectorSection title="Outline and shadow">
        <ColorInput label="Outline colour" value={t.outlineColor} disabled={locked} onChange={(outlineColor) => set({ outlineColor })} />
        <ValueSlider
          label="Outline width"
          value={t.outlineWidth}
          spec={{ min: 0, max: 40, step: 0.5, scale: 1, unit: " px" }}
          defaultValue={0}
          disabled={locked}
          onChange={(outlineWidth) => set({ outlineWidth })}
        />
        <ColorInput label="Shadow colour" alpha value={t.shadowColor} disabled={locked} onChange={(shadowColor) => set({ shadowColor })} />
        <ValueSlider
          label="Shadow blur"
          value={t.shadowBlur}
          spec={{ min: 0, max: 100, step: 1, scale: 1, unit: " px" }}
          defaultValue={0}
          disabled={locked}
          onChange={(shadowBlur) => set({ shadowBlur })}
        />
        <ValueSlider
          label="Shadow X"
          value={t.shadowX}
          spec={{ min: -200, max: 200, step: 1, scale: 1, unit: " px" }}
          defaultValue={0}
          disabled={locked}
          onChange={(shadowX) => set({ shadowX })}
        />
        <ValueSlider
          label="Shadow Y"
          value={t.shadowY}
          spec={{ min: -200, max: 200, step: 1, scale: 1, unit: " px" }}
          defaultValue={0}
          disabled={locked}
          onChange={(shadowY) => set({ shadowY })}
        />
      </InspectorSection>

      <InspectorSection title="Text animation">
        <AnimationRow label="In" value={t.animIn} maxSeconds={half} disabled={locked} onChange={(animIn) => set({ animIn })} />
        <AnimationRow label="Out" value={t.animOut} maxSeconds={half} disabled={locked} onChange={(animOut) => set({ animOut })} />
      </InspectorSection>
    </>
  );
}
