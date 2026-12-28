import { useId, type ReactNode } from "react";

interface FieldProps {
  label: string;
  /** Receives the generated id so the control can be linked to its label. */
  children: (id: string) => ReactNode;
  hint?: string | undefined;
}

/** Label + control row used throughout the inspector. */
export function Field({ label, children, hint }: FieldProps) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-2xs font-medium tracking-wide text-fg-subtle uppercase">
        {label}
      </label>
      {children(id)}
      {hint && <p className="text-2xs text-fg-subtle">{hint}</p>}
    </div>
  );
}

interface ReadoutProps {
  label: string;
  value: string;
}

/** Read-only key/value line. */
export function Readout({ label, value }: ReadoutProps) {
  return (
    <div className="flex items-center justify-between gap-3 text-xs">
      <span className="text-fg-subtle">{label}</span>
      <span className="truncate font-mono text-fg-muted">{value}</span>
    </div>
  );
}
