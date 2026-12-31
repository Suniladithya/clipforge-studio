import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/cn";
import { Icon, type IconName } from "./Icon";

interface PanelProps extends HTMLAttributes<HTMLElement> {
  /** Accessible region name. */
  label: string;
  children: ReactNode;
}

/** A workspace region: rounded card, flex column, never overflows its grid cell. */
export function Panel({ label, className, children, ...rest }: PanelProps) {
  return (
    <section
      aria-label={label}
      className={cn(
        "flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-panel",
        className,
      )}
      {...rest}
    >
      {children}
    </section>
  );
}

interface PanelHeaderProps {
  title: string;
  icon?: IconName;
  /** Right-aligned controls. */
  actions?: ReactNode;
  /** Replaces the icon and title (e.g. tabs switching the panel's content). */
  tabs?: ReactNode;
  className?: string;
}

export function PanelHeader({ title, icon, actions, tabs, className }: PanelHeaderProps) {
  return (
    <header
      className={cn(
        "flex h-9 shrink-0 items-center gap-2 border-b border-border bg-panel-raised px-3",
        className,
      )}
    >
      {tabs ?? (
        <>
          {icon && <Icon name={icon} size={14} className="text-fg-subtle" />}
          <h2 className="truncate text-xs font-semibold tracking-wide text-fg-muted uppercase">{title}</h2>
        </>
      )}
      {actions && <div className="ml-auto flex items-center gap-1">{actions}</div>}
    </header>
  );
}
