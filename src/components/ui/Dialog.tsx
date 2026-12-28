import { type ReactNode, useEffect, useId, useRef } from "react";
import { cn } from "@/lib/cn";
import { IconButton } from "./IconButton";

interface DialogProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}

/**
 * Modal dialog on the native <dialog> element: focus is kept inside, Esc
 * closes it, and the page behind is inert.
 */
export function Dialog({ open, title, onClose, children, footer, className }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className={cn(
        "m-auto max-h-[90vh] w-[560px] max-w-[94vw] overflow-hidden rounded-lg border border-border bg-panel p-0 text-fg shadow-2xl",
        "backdrop:bg-black/60",
        className,
      )}
    >
      {open && (
        <div className="flex max-h-[90vh] flex-col">
          <header className="flex items-center gap-2 border-b border-border px-4 py-3">
            <h2 id={titleId} className="flex-1 text-sm font-semibold">
              {title}
            </h2>
            <IconButton icon="x" label="Close" size="xs" onClick={onClose} />
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">{children}</div>
          {footer && (
            <footer className="flex items-center justify-end gap-2 border-t border-border px-4 py-3">{footer}</footer>
          )}
        </div>
      )}
    </dialog>
  );
}
