import type { InputHTMLAttributes } from "react";
import { cn } from "@/lib/cn";

interface SliderProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange"> {
  value: number;
  onValueChange: (value: number) => void;
  label: string;
}

export function Slider({ value, onValueChange, label, className, ...rest }: SliderProps) {
  return (
    <input
      type="range"
      aria-label={label}
      title={label}
      value={value}
      onChange={(e) => onValueChange(Number(e.target.value))}
      className={cn("h-1 cursor-pointer accent-(--color-accent)", className)}
      {...rest}
    />
  );
}
