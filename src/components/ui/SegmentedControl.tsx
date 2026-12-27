import { cn } from "@/lib/cn";

interface SegmentedControlProps<T extends string> {
  label: string;
  value: T;
  options: readonly T[];
  onValueChange: (value: T) => void;
  /** Display text per option; defaults to the value itself. */
  getLabel?: (option: T) => string;
  size?: "sm" | "md";
  id?: string;
}

/** A row of mutually exclusive options (radio group semantics). */
export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onValueChange,
  getLabel = (o) => o,
  size = "md",
  id,
}: SegmentedControlProps<T>) {
  return (
    <div
      id={id}
      role="radiogroup"
      aria-label={label}
      className="flex rounded-md border border-border bg-surface p-0.5"
    >
      {options.map((option) => {
        const active = option === value;
        return (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onValueChange(option)}
            className={cn(
              "flex-1 truncate rounded-[5px] px-1 font-medium transition-colors",
              size === "sm" ? "h-6 text-2xs" : "h-7 text-xs",
              active ? "bg-panel-raised text-accent shadow-sm" : "text-fg-muted hover:text-fg",
            )}
          >
            {getLabel(option)}
          </button>
        );
      })}
    </div>
  );
}
