import { cn } from "@/lib/cn";

interface SegmentedControlProps<T extends string> {
  label: string;
  value: T;
  options: readonly T[];
  onValueChange: (value: T) => void;
  id?: string;
}

/** A row of mutually exclusive options (radio group semantics). */
export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onValueChange,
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
              "h-7 flex-1 rounded-[5px] px-1 text-xs font-medium transition-colors",
              active ? "bg-panel-raised text-accent shadow-sm" : "text-fg-muted hover:text-fg",
            )}
          >
            {option}
          </button>
        );
      })}
    </div>
  );
}
