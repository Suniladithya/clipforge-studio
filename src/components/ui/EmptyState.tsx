import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { Icon, type IconName } from "./Icon";

interface EmptyStateProps {
  icon: IconName;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div className={cn("flex flex-col items-center justify-center gap-2 p-6 text-center", className)}>
      <div className="mb-1 flex h-10 w-10 items-center justify-center rounded-full bg-surface text-fg-subtle">
        <Icon name={icon} size={18} />
      </div>
      <p className="text-[13px] font-medium text-fg">{title}</p>
      {description && <p className="max-w-60 text-xs leading-relaxed text-fg-subtle">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
