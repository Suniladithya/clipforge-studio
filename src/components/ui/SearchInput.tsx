import type { InputHTMLAttributes } from "react";
import { cn } from "@/lib/cn";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";

interface SearchInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type"> {
  value: string;
  onValueChange: (value: string) => void;
  label: string;
}

export function SearchInput({ value, onValueChange, label, className, ...rest }: SearchInputProps) {
  return (
    <div className={cn("relative flex items-center", className)}>
      <Icon name="search" size={14} className="pointer-events-none absolute left-2 text-fg-subtle" />
      <input
        type="search"
        aria-label={label}
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && value) {
            e.stopPropagation();
            onValueChange("");
          }
        }}
        spellCheck={false}
        className="h-7 w-full rounded-md border border-border bg-surface pr-7 pl-7 text-xs text-fg placeholder:text-fg-subtle hover:border-border-strong focus:border-accent focus:outline-none [&::-webkit-search-cancel-button]:hidden"
        {...rest}
      />
      {value && (
        <IconButton
          icon="x"
          label="Clear search"
          size="xs"
          className="absolute right-1"
          onClick={() => onValueChange("")}
        />
      )}
    </div>
  );
}
