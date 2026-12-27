import { useEffect, useRef, useState } from "react";
import { IconButton } from "@/components/ui";
import { SHORTCUTS } from "./useTimelineShortcuts";

/** Toolbar button with a popover listing the keyboard shortcuts. */
export function ShortcutsHelp() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <IconButton icon="keyboard" label="Keyboard shortcuts" pressed={open} onClick={() => setOpen((o) => !o)} />
      {open && (
        <div
          role="dialog"
          aria-label="Keyboard shortcuts"
          className="absolute right-0 bottom-full z-50 mb-2 w-[22rem] rounded-md border border-border-strong bg-panel-raised p-3 shadow-xl shadow-black/50"
        >
          <p className="mb-2 text-xs font-semibold text-fg">Keyboard shortcuts</p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            {SHORTCUTS.map(([keys, action]) => (
              <div key={keys} className="contents">
                <dt className="font-mono text-[11px] whitespace-nowrap text-accent">{keys}</dt>
                <dd className="text-fg-muted">{action}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-[11px] leading-relaxed text-fg-subtle">
            Mouse: drag clips to move (also between tracks), drag clip edges to trim, Ctrl/Shift+click or drag on empty
            space to select several, right-click for more. Drag media from the library onto a track, or below the last
            track to create a new one.
          </p>
        </div>
      )}
    </div>
  );
}
