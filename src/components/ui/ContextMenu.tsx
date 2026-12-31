import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";
import { cn } from "@/lib/cn";
import { Icon, type IconName } from "./Icon";

export type MenuItem =
  | {
      label: string;
      onSelect: () => void;
      icon?: IconName;
      shortcut?: string;
      disabled?: boolean;
      danger?: boolean;
    }
  | "separator";

interface MenuState {
  menu: { x: number; y: number; items: MenuItem[] } | null;
  close: () => void;
}

const useMenuStore = create<MenuState>()((set) => ({
  menu: null,
  close: () => set({ menu: null }),
}));

/** Opens a context menu at the pointer. Call from an onContextMenu handler. */
export function openContextMenu(e: ReactMouseEvent, items: MenuItem[]): void {
  e.preventDefault();
  e.stopPropagation();
  useMenuStore.setState({ menu: { x: e.clientX, y: e.clientY, items } });
}

/** Opens a menu at a point (e.g. under a menu button). */
export function openMenuAt(x: number, y: number, items: MenuItem[]): void {
  useMenuStore.setState({ menu: { x, y, items } });
}

/** Renders the open context menu. Mount once, near the app root. */
export function ContextMenuHost() {
  const menu = useMenuStore((s) => s.menu);
  const close = useMenuStore((s) => s.close);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });

  // Keep the menu inside the window.
  useLayoutEffect(() => {
    if (!menu || !ref.current) return;
    const { width, height } = ref.current.getBoundingClientRect();
    setPos({
      x: Math.min(menu.x, window.innerWidth - width - 4),
      y: Math.min(menu.y, window.innerHeight - height - 4),
    });
    ref.current.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
  }, [menu, close]);

  if (!menu) return null;

  const moveFocus = (dir: 1 | -1) => {
    const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[(i + dir + buttons.length) % buttons.length]?.focus();
  };

  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-orientation="vertical"
      className="fixed z-[1000] min-w-52 rounded-md border border-border-strong bg-panel-raised py-1 shadow-xl shadow-black/50"
      style={{ left: pos.x, top: pos.y }}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          moveFocus(1);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          moveFocus(-1);
        }
        e.stopPropagation(); // keep editor shortcuts from firing while the menu is open
      }}
    >
      {menu.items.map((item, i) =>
        item === "separator" ? (
          <div key={`sep-${i}`} role="separator" className="my-1 h-px bg-border" />
        ) : (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onClick={() => {
              close();
              item.onSelect();
            }}
            className={cn(
              "flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs outline-none",
              "focus:bg-surface-hover enabled:hover:bg-surface-hover disabled:opacity-40",
              item.danger ? "text-rose-300" : "text-fg",
            )}
          >
            <span className="w-4 shrink-0 text-fg-muted">{item.icon && <Icon name={item.icon} size={14} />}</span>
            <span className="flex-1">{item.label}</span>
            {item.shortcut && <span className="font-mono text-[10px] text-fg-subtle">{item.shortcut}</span>}
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}
