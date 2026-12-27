import type { ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/cn";
import { Icon, type IconName } from "./Icon";

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  icon: IconName;
  /** Accessible name; also shown as the tooltip. */
  label: string;
  /** Toggle buttons: renders `aria-pressed` and an active style. */
  pressed?: boolean;
  size?: "xs" | "sm" | "md";
}

const SIZE = { xs: "h-5 w-5", sm: "h-7 w-7", md: "h-8 w-8" } as const;
const ICON_SIZE = { xs: 12, sm: 15, md: 17 } as const;

export function IconButton({
  icon,
  label,
  pressed,
  size = "sm",
  className,
  title,
  type = "button",
  ...rest
}: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={title ?? label}
      aria-pressed={pressed}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-md transition-colors",
        "text-fg-muted hover:bg-surface hover:text-fg",
        "disabled:pointer-events-none disabled:opacity-35",
        pressed && "bg-surface text-accent hover:text-accent",
        SIZE[size],
        className,
      )}
      {...rest}
    >
      <Icon name={icon} size={ICON_SIZE[size]} />
    </button>
  );
}
