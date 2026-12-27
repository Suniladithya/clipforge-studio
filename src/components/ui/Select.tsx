import type { SelectHTMLAttributes } from "react";
import { cn } from "@/lib/cn";

export interface SelectOption<T extends string | number> {
  value: T;
  label: string;
}

interface SelectProps<T extends string | number>
  extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "value" | "onChange"> {
  value: T;
  options: readonly SelectOption<T>[];
  onValueChange: (value: T) => void;
}

/** Native <select> (lightweight, keyboard accessible) with typed values. */
export function Select<T extends string | number>({
  value,
  options,
  onValueChange,
  className,
  ...rest
}: SelectProps<T>) {
  return (
    <select
      value={String(value)}
      onChange={(e) => {
        const match = options.find((o) => String(o.value) === e.target.value);
        if (match) onValueChange(match.value);
      }}
      className={cn(
        "h-8 w-full rounded-md border border-border bg-surface px-2 text-[13px] text-fg",
        "hover:border-border-strong focus:border-accent focus:outline-none",
        className,
      )}
      {...rest}
    >
      {options.map((o) => (
        <option key={String(o.value)} value={String(o.value)} className="bg-panel">
          {o.label}
        </option>
      ))}
    </select>
  );
}
