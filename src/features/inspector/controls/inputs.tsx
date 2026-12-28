import { IconButton, Slider } from "@/components/ui";
import type { ParamSpec } from "@/timeline/params";
import { cn } from "@/lib/cn";
import { NumberInput } from "./ParamControl";

/** A labelled slider + number field for a plain (not keyframable) setting. */
export function ValueSlider({
  label,
  value,
  spec,
  onChange,
  disabled,
  defaultValue,
}: {
  label: string;
  value: number;
  spec: Omit<ParamSpec, "label" | "default">;
  onChange: (v: number) => void;
  disabled?: boolean | undefined;
  defaultValue?: number;
}) {
  const full: ParamSpec = { ...spec, label, default: defaultValue ?? spec.min };
  return (
    <div className="flex flex-col gap-1" data-setting={label}>
      <div className="flex items-center gap-1">
        <span className="flex-1 truncate text-xs text-fg-muted">{label}</span>
        <NumberInput label={label} value={value} spec={full} onCommit={onChange} disabled={disabled} />
        {defaultValue !== undefined && (
          <IconButton
            size="xs"
            icon="reset"
            label={`Reset ${label.toLowerCase()}`}
            disabled={disabled || value === defaultValue}
            onClick={() => onChange(defaultValue)}
          />
        )}
      </div>
      <Slider
        label={label}
        min={spec.min}
        max={spec.max}
        step={spec.step}
        value={value}
        disabled={disabled}
        onValueChange={onChange}
        className="w-full"
      />
    </div>
  );
}

const HEX = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i;

/** Splits #rrggbb[aa] into the colour and an opacity 0..1. */
export function splitColor(c: string): { rgb: string; alpha: number } {
  const m = HEX.exec(c);
  if (!m) return { rgb: "#000000", alpha: 1 };
  return { rgb: `#${m[1]}`, alpha: m[2] ? Number.parseInt(m[2], 16) / 255 : 1 };
}

export function joinColor(rgb: string, alpha: number): string {
  const a = Math.round(Math.min(1, Math.max(0, alpha)) * 255);
  return a === 255 ? rgb : `${rgb}${a.toString(16).padStart(2, "0")}`;
}

/** Colour swatch, optionally with an opacity field. */
export function ColorInput({
  label,
  value,
  onChange,
  disabled,
  alpha = false,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean | undefined;
  alpha?: boolean;
}) {
  const { rgb, alpha: a } = splitColor(value);
  return (
    <div className="flex items-center gap-2" data-setting={label}>
      <span className="flex-1 truncate text-xs text-fg-muted">{label}</span>
      <input
        type="color"
        aria-label={label}
        disabled={disabled}
        value={rgb}
        onChange={(e) => onChange(joinColor(e.target.value, a))}
        className="h-6 w-10 cursor-pointer rounded border border-border bg-surface px-0.5 disabled:opacity-50"
      />
      {alpha && (
        <NumberInput
          label={`${label} opacity`}
          value={a}
          spec={{ label: "", default: 1, min: 0, max: 1, step: 0.01, scale: 100, unit: "%" }}
          onCommit={(v) => onChange(joinColor(rgb, v))}
          disabled={disabled}
        />
      )}
    </div>
  );
}

/** Small on/off toggle button with a text label. */
export function Toggle({
  label,
  pressed,
  onChange,
  disabled,
  className,
}: {
  label: string;
  pressed: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean | undefined;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      disabled={disabled}
      onClick={() => onChange(!pressed)}
      className={cn(
        "h-6 rounded-md border px-2 text-2xs font-medium transition-colors disabled:opacity-40",
        pressed ? "border-accent/60 bg-accent/15 text-accent" : "border-border bg-surface text-fg-muted hover:text-fg",
        className,
      )}
    >
      {label}
    </button>
  );
}
