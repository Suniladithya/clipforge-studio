import { useExportStore } from "@/store/exportStore";
import { memo, useEffect, useState } from "react";
import { Button, IconButton, type MenuItem, openMenuAt } from "@/components/ui";
import { cn } from "@/lib/cn";
import { isTauri } from "@/lib/tauri/commands";
import { renameProjectCommand } from "@/timeline/commands";
import { useLayoutStore } from "@/store/layoutStore";
import { projectFileName, useProjectPrefs, useProjectStore } from "@/store/projectStore";
import { openProject, saveProject, saveProjectAs } from "@/features/project/projectActions";
import { useProjectUi } from "@/features/project/projectUi";

function fileMenu(): MenuItem[] {
  const s = useProjectStore.getState();
  const ui = useProjectUi.getState();
  const missing = s.loaded && isTauri();
  return [
    { label: "New project…", icon: "plus", shortcut: "Ctrl+N", onSelect: () => ui.show("new") },
    { label: "Open…", icon: "folder", shortcut: "Ctrl+O", onSelect: () => void openProject() },
    { label: "Open recent…", onSelect: () => ui.show("recent") },
    "separator",
    { label: "Save", icon: "check", shortcut: "Ctrl+S", disabled: s.busy, onSelect: () => void saveProject() },
    { label: "Save as…", shortcut: "Ctrl+Shift+S", disabled: s.busy, onSelect: () => void saveProjectAs() },
    { label: "Save as template…", onSelect: () => ui.show("saveTemplate") },
    "separator",
    { label: "Missing media…", icon: "alert", disabled: !missing, onSelect: () => ui.show("missing") },
    {
      label: s.filePath ? "Revert to saved" : "Discard changes",
      icon: "reset",
      disabled: !s.dirty || s.busy,
      onSelect: () => void s.revert(),
    },
  ];
}

/** Where the project's changes are: in the file, autosaved, or not saved yet. */
function SaveStatus() {
  const saveState = useProjectStore((s) => s.saveState);
  const saveError = useProjectStore((s) => s.saveError);
  const dirty = useProjectStore((s) => s.dirty);
  const filePath = useProjectStore((s) => s.filePath);
  const busy = useProjectStore((s) => s.busy);
  const autosave = useProjectPrefs((s) => s.autosave);
  const minutes = useProjectPrefs((s) => s.autosaveMinutes);
  const file = projectFileName(filePath);
  let label: string;
  if (saveState === "error") label = "Autosave failed";
  else if (busy) label = "Saving…";
  else if (!file) label = dirty ? "Not saved yet" : "Untitled";
  else label = dirty ? "Unsaved changes" : "Saved";
  const title = [
    file ? filePath : "This project has no file yet: use Save to choose where it goes.",
    saveError ?? "Every edit is kept for crash recovery as you work.",
    file && autosave ? `The project file is saved automatically every ${minutes} min.` : null,
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <span role="status" title={title} className={cn("flex items-center gap-1.5 text-2xs", saveState === "error" ? "text-rose-400" : "text-fg-subtle")}>
      {dirty && <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-amber-400" />}
      {file && <span className="max-w-48 truncate font-mono text-fg-muted">{file}</span>}
      {label}
    </span>
  );
}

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

  return (
    <header className="flex h-11 shrink-0 items-center gap-3 px-3">
      <div className="flex items-center gap-2">
        <img src="/favicon.svg" alt="" className="h-6 w-6" draggable={false} />
        <span className="text-[13px] font-semibold tracking-tight text-fg">
          ClipForge <span className="font-normal text-fg-muted">Studio</span>
        </span>
      </div>

      <div className="h-5 w-px bg-border" />
      <Button
        variant="ghost"
        size="sm"
        aria-haspopup="menu"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          openMenuAt(r.left, r.bottom + 4, fileMenu());
        }}
      >
        File
      </Button>
      <ProjectNameInput />
      <SaveStatus />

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
