import { cn } from "@/lib/cn";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";

interface NoticeProps {
  tone: "error" | "warning";
  title: string;
  details?: readonly string[];
  onDismiss?: () => void;
  /** Details beyond this count are summarised as "+N more". */
  maxDetails?: number;
}

/** Inline, dismissible message for errors and warnings. */
export function Notice({ tone, title, details = [], onDismiss, maxDetails = 4 }: NoticeProps) {
  const shown = details.slice(0, maxDetails);
  const hidden = details.length - shown.length;
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "flex gap-2 rounded-md border px-2.5 py-2 text-xs",
        tone === "error" ? "border-rose-500/40 bg-rose-500/10" : "border-amber-500/40 bg-amber-500/10",
      )}
    >
      <Icon
        name="alert"
        size={14}
        className={cn("mt-0.5 shrink-0", tone === "error" ? "text-rose-400" : "text-amber-400")}
      />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-fg">{title}</p>
        {shown.length > 0 && (
          <ul className="mt-1 space-y-0.5 text-fg-muted">
            {shown.map((d, i) => (
              <li key={i} className="break-words">
                {d}
              </li>
            ))}
            {hidden > 0 && <li className="text-fg-subtle">+{hidden} more</li>}
          </ul>
        )}
      </div>
      {onDismiss && <IconButton icon="x" label="Dismiss" size="xs" onClick={onDismiss} />}
    </div>
  );
}
