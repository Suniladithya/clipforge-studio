import type { ReactNode } from "react";

interface InspectorSectionProps {
  title: string;
  children: ReactNode;
}

export function InspectorSection({ title, children }: InspectorSectionProps) {
  return (
    <section className="flex flex-col gap-3 border-b border-border px-3 py-3.5 last:border-b-0">
      <h3 className="text-xs font-semibold text-fg">{title}</h3>
      {children}
    </section>
  );
}
