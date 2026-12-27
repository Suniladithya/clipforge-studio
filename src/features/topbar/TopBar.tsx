import { memo } from "react";
import { Button, IconButton } from "@/components/ui";
import { useLayoutStore } from "@/store/layoutStore";
import { useProjectStore } from "@/store/projectStore";

const NOT_YET = "Not available yet: arrives with the editing features";

export const TopBar = memo(function TopBar() {
  const name = useProjectStore((s) => s.name);
  const setName = useProjectStore((s) => s.setName);
  const resetLayout = useLayoutStore((s) => s.resetLayout);

  return (
    <header className="flex h-11 shrink-0 items-center gap-3 px-3">
      <div className="flex items-center gap-2">
        <img src="/favicon.svg" alt="" className="h-6 w-6" draggable={false} />
        <span className="text-[13px] font-semibold tracking-tight text-fg">
          ClipForge <span className="font-normal text-fg-muted">Studio</span>
        </span>
      </div>

      <div className="h-5 w-px bg-border" />

      <input
        aria-label="Project name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={(e) => {
          if (!e.target.value.trim()) setName("Untitled Project");
        }}
        spellCheck={false}
        maxLength={80}
        className="h-7 w-56 rounded-md border border-transparent bg-transparent px-2 text-[13px] text-fg hover:border-border focus:border-accent focus:bg-surface focus:outline-none"
      />

      <div className="ml-auto flex items-center gap-1">
        <IconButton icon="undo" label="Undo" title={`Undo. ${NOT_YET}`} disabled />
        <IconButton icon="redo" label="Redo" title={`Redo. ${NOT_YET}`} disabled />
        <IconButton icon="layout" label="Reset panel layout" onClick={resetLayout} />
        <div className="mx-1 h-5 w-px bg-border" />
        <Button variant="primary" icon="export" disabled title="Export arrives once FFmpeg rendering is implemented">
          Export
        </Button>
      </div>
    </header>
  );
});
