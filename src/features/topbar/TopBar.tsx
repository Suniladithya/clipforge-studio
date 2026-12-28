import { useExportStore } from "@/store/exportStore";
import { memo, useEffect, useState } from "react";
import { Button, IconButton } from "@/components/ui";
import { cn } from "@/lib/cn";
import { renameProjectCommand } from "@/timeline/commands";
import { useLayoutStore } from "@/store/layoutStore";
import { useProjectStore } from "@/store/projectStore";

const SAVE_LABEL = { saved: "Saved", pending: "Unsaved changes", saving: "Saving…", error: "Save failed" } as const;

function ProjectNameInput() {
  const name = useProjectStore((s) => s.project.name);
  const execute = useProjectStore((s) => s.execute);
  const [draft, setDraft] = useState(name);
  useEffect(() => setDraft(name), [name]);

  const commit = () => {
    if (draft.trim()) execute(renameProjectCommand(draft));
    else setDraft(name);
  };

  return (
    <input
      aria-label="Project name"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          setDraft(name);
          e.currentTarget.blur();
        }
      }}
      spellCheck={false}
      maxLength={80}
      className="h-7 w-56 rounded-md border border-transparent bg-transparent px-2 text-[13px] text-fg hover:border-border focus:border-accent focus:bg-surface focus:outline-none"
    />
  );
}

export const TopBar = memo(function TopBar() {
  const resetLayout = useLayoutStore((s) => s.resetLayout);
  const undoEntry = useProjectStore((s) => s.history.past.at(-1));
  const redoEntry = useProjectStore((s) => s.history.future[0]);
  const undo = useProjectStore((s) => s.undo);
  const redo = useProjectStore((s) => s.redo);
  const saveState = useProjectStore((s) => s.saveState);
  const saveError = useProjectStore((s) => s.saveError);

  return (
    <header className="flex h-11 shrink-0 items-center gap-3 px-3">
      <div className="flex items-center gap-2">
        <img src="/favicon.svg" alt="" className="h-6 w-6" draggable={false} />
        <span className="text-[13px] font-semibold tracking-tight text-fg">
          ClipForge <span className="font-normal text-fg-muted">Studio</span>
        </span>
      </div>

      <div className="h-5 w-px bg-border" />
      <ProjectNameInput />
      <span
        role="status"
        title={saveError ?? "Every edit is saved automatically to the project database"}
        className={cn("text-2xs", saveState === "error" ? "text-rose-400" : "text-fg-subtle")}
      >
        {SAVE_LABEL[saveState]}
      </span>

      <div className="ml-auto flex items-center gap-1">
        <IconButton
          icon="undo"
          label={undoEntry ? `Undo ${undoEntry.label} (Ctrl+Z)` : "Nothing to undo"}
          disabled={!undoEntry}
          onClick={undo}
        />
        <IconButton
          icon="redo"
          label={redoEntry ? `Redo ${redoEntry.label} (Ctrl+Y)` : "Nothing to redo"}
          disabled={!redoEntry}
          onClick={redo}
        />
        <IconButton icon="layout" label="Reset panel layout" onClick={resetLayout} />
        <div className="mx-1 h-5 w-px bg-border" />
        <ExportButton />
      </div>
    </header>
  );
});

/** Opens the export dialog; shows the percentage while an export runs. */
function ExportButton() {
  const openDialog = useExportStore((s) => s.openDialog);
  const progress = useExportStore((s) => (s.job ? Math.floor(s.job.progress * 100) : null));
  return (
    <Button variant="primary" icon="export" onClick={openDialog} title="Export the timeline as an MP4 video">
      {progress === null ? "Export" : `Exporting ${progress}%`}
    </Button>
  );
}
