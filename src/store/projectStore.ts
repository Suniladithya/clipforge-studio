import { create } from "zustand";
import { persist } from "zustand/middleware";
import { errorMessage } from "@/types/system";
import type { TimelineCommand } from "@/timeline/history";
import { emptyHistory, executeCommand, redo, undo, type History } from "@/timeline/history";
import type { Project } from "@/timeline/model";
import { createProject } from "@/timeline/operations";
import { parsePayload, remapAssets, toPayload } from "@/timeline/serialize";
import {
  discardProjectChanges,
  isTauri,
  loadProject,
  newProject,
  type OpenedProject,
  openProjectDialog,
  openRecentProject,
  saveProject,
  saveProjectFile,
} from "@/lib/tauri/commands";
import { useSelectionStore } from "./selectionStore";
import { useMediaStore } from "./mediaStore";
import { parseExportOptions, useExportStore } from "./exportStore";

export type SaveState = "saved" | "pending" | "saving" | "error";

/** How the project file is kept up to date (remembered between launches). */
export interface ProjectPrefs {
  /** Save the project file automatically (projects that have a file). */
  autosave: boolean;
  /** Minutes between automatic saves of the project file. */
  autosaveMinutes: 1 | 2 | 5 | 10;
}

export const useProjectPrefs = create<ProjectPrefs & { set: (p: Partial<ProjectPrefs>) => void }>()(
  persist((set) => ({ autosave: true, autosaveMinutes: 2, set: (p) => set(p) }), {
    name: "clipforge.project-prefs",
    partialize: (s) => ({ autosave: s.autosave, autosaveMinutes: s.autosaveMinutes }),
  }),
);

/**
 * The open project (timeline document) and its undo history. Every change
 * goes through `execute(command)`, so every edit is undoable.
 *
 * Two kinds of saving:
 *  - the *working copy* is written to the app database 400 ms after every
 *    edit (`saveState`). That is what crash recovery restores.
 *  - the *project file* (.cfproj) is written on Save / Save As, and
 *    periodically when autosave is on (`dirty` = edits not in the file).
 */
interface ProjectState {
  project: Project;
  history: History;
  /** False until the open project has been loaded. */
  loaded: boolean;
  /** Set when the saved document could not be read. */
  loadError: string | null;
  saveState: SaveState;
  saveError: string | null;

  /** Database id of the open project. */
  projectId: number | null;
  /** The project file; null while untitled. */
  filePath: string | null;
  /** Edits not yet in the project file (or, untitled, never saved). */
  dirty: boolean;
  /** ISO time of the last project-file save in this session. */
  lastFileSave: string | null;
  /** An interrupted session left unsaved edits: ask whether to keep them. */
  recovery: OpenedProject["recovery"];
  /** A message to show once (e.g. damaged file opened from its backup). */
  notice: string | null;
  /** A file operation (open/save) is running. */
  busy: boolean;
  fileError: string | null;

  /** Runs an edit. Returns false if it changed nothing (not recorded). */
  execute: (command: TimelineCommand) => boolean;
  undo: () => void;
  redo: () => void;
  load: () => Promise<void>;
  /** Writes the working copy now if there are unsaved changes. */
  flush: () => Promise<void>;
  /** The payload saved to the database and file: the project plus its export settings. */
  payload: () => string;
  /** Save (Save As with `saveAs`). Resolves false if cancelled or failed. */
  saveFile: (saveAs?: boolean) => Promise<boolean>;
  /** These replace the open project: the caller has dealt with unsaved changes first. */
  newProject: (templateDocument?: string | null) => Promise<boolean>;
  openDialog: () => Promise<boolean>;
  openRecent: (id: number) => Promise<boolean>;
  /** Drops unsaved edits and reloads the project as last saved. */
  revert: () => Promise<void>;
  /** Answers the recovery prompt. */
  resolveRecovery: (keep: boolean) => Promise<void>;
  dismissNotice: () => void;
  dismissFileError: () => void;
  /** Something saved with the project changed outside the timeline (export settings). */
  touch: () => void;
}

const SAVE_DEBOUNCE_MS = 400;
/** True while an opened project's export settings are applied (not an edit). */
let applying = false;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let saving: Promise<void> | null = null;
/** The startup load in progress (React runs mount effects twice in development). */
let loading: Promise<void> | null = null;

export function projectFileName(path: string | null): string | null {
  return path === null ? null : (path.split(/[\\/]/).pop() ?? path);
}

export const useProjectStore = create<ProjectState>()((set, get) => {
  const afterChange = () => {
    const { project } = get();
    useSelectionStore.getState().pruneClips((id) => id in project.clips);
    const sel = useSelectionStore.getState().selection;
    if (sel?.kind === "track" && !project.tracks.some((t) => t.id === sel.id)) {
      useSelectionStore.getState().select(null);
    }
    set({ dirty: true });
    scheduleSave();
  };

  const scheduleSave = () => {
    if (!get().loaded || !isTauri()) return;
    set({ saveState: "pending" });
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void get().flush(), SAVE_DEBOUNCE_MS);
  };

  /** Shows a project the backend opened. */
  const show = async (opened: OpenedProject) => {
    clearTimeout(saveTimer);
    let project: Project | null = null;
    let loadError: string | null = null;
    if (opened.document !== null) {
      const parsed = parsePayload(opened.document);
      if (parsed.ok) {
        project = remapAssets(parsed.project, opened.assetMap);
        const options = parseExportOptions(parsed.exportSettings);
        applying = true;
        try {
          if (options) useExportStore.getState().setOptions(options);
        } finally {
          applying = false;
        }
      } else {
        loadError = `The project could not be read (${parsed.error}). A new empty timeline was started; it replaces the saved one when you make an edit.`;
      }
    }
    useSelectionStore.getState().select(null);
    useSelectionStore.getState().pruneClips(() => false);
    set({
      project: project ?? createProject(opened.name),
      history: emptyHistory(),
      loaded: true,
      loadError,
      saveState: "saved",
      saveError: null,
      projectId: opened.id,
      filePath: opened.filePath,
      dirty: opened.dirty,
      lastFileSave: null,
      recovery: opened.recovery,
      notice: opened.notice,
      fileError: null,
    });
    await useMediaStore.getState().setProject(opened.id);
  };

  /** Runs a file operation that may replace the project. */
  const run = async (op: () => Promise<OpenedProject | null>): Promise<boolean> => {
    if (get().busy) return false;
    set({ busy: true, fileError: null });
    try {
      await get().flush();
      const opened = await op();
      if (!opened) return false;
      await show(opened);
      return true;
    } catch (e) {
      set({ fileError: errorMessage(e) });
      return false;
    } finally {
      set({ busy: false });
    }
  };

  return {
    project: createProject("Untitled Project"),
    history: emptyHistory(),
    loaded: false,
    loadError: null,
    saveState: "saved",
    saveError: null,
    projectId: null,
    filePath: null,
    dirty: false,
    lastFileSave: null,
    recovery: null,
    notice: null,
    busy: false,
    fileError: null,

    execute: (command) => {
      const { project, history } = get();
      const r = executeCommand(project, history, command);
      if (!r.changed) return false;
      set({ project: r.project, history: r.history });
      afterChange();
      return true;
    },

    undo: () => {
      const r = undo(get().project, get().history);
      if (!r.changed) return;
      set({ project: r.project, history: r.history });
      afterChange();
    },

    redo: () => {
      const r = redo(get().project, get().history);
      if (!r.changed) return;
      set({ project: r.project, history: r.history });
      afterChange();
    },

    load: () => {
      if (!isTauri()) {
        set({ loaded: true });
        return Promise.resolve();
      }
      if (get().loaded) return Promise.resolve();
      loading ??= (async () => {
        try {
          await show(await loadProject());
        } catch (e) {
          set({ loaded: true, loadError: `Could not load the project: ${errorMessage(e)}` });
        } finally {
          loading = null;
        }
      })();
      return loading;
    },

    payload: () => toPayload(get().project, useExportStore.getState().options),

    flush: async () => {
      clearTimeout(saveTimer);
      if (saving) await saving; // keep saves in order
      if (get().saveState !== "pending" && get().saveState !== "error") return;
      const project = get().project;
      set({ saveState: "saving" });
      saving = saveProject(get().payload())
        .then(() => {
          // Only "saved" if nothing changed while saving.
          if (get().project === project) set({ saveState: "saved", saveError: null });
          else set({ saveState: "pending" });
        })
        .catch((e: unknown) => set({ saveState: "error", saveError: errorMessage(e) }))
        .finally(() => {
          saving = null;
        });
      await saving;
      if (get().saveState === "pending") scheduleSave();
    },

    saveFile: async (saveAs = false) => {
      if (!isTauri() || get().busy) return false;
      set({ busy: true, fileError: null });
      try {
        await get().flush();
        const project = get().project;
        const saved = await saveProjectFile(get().payload(), saveAs);
        if (!saved) return false;
        set({
          filePath: saved.filePath,
          lastFileSave: saved.savedAt,
          // Edits made while writing stay unsaved.
          dirty: get().project !== project,
          recovery: null,
        });
        return true;
      } catch (e) {
        set({ fileError: `Could not save the project: ${errorMessage(e)}` });
        return false;
      } finally {
        set({ busy: false });
      }
    },

    newProject: (templateDocument = null) => run(() => newProject(templateDocument)),
    openDialog: () => run(openProjectDialog),
    openRecent: (id) => run(() => openRecentProject(id)),

    revert: async () => {
      await run(discardProjectChanges);
    },

    resolveRecovery: async (keep) => {
      if (keep) {
        set({ recovery: null, dirty: true, saveState: "pending" });
        // Write the recovered edits to the project file right away (the
        // previous file stays as .bak); an untitled project keeps them in
        // the working copy until it is saved.
        if (get().filePath) await get().saveFile(false);
        else await get().flush();
        return;
      }
      set({ recovery: null });
      await get().revert();
    },

    touch: () => {
      if (applying || !get().loaded) return;
      set({ dirty: true });
      scheduleSave();
    },

    dismissNotice: () => set({ notice: null }),
    dismissFileError: () => set({ fileError: null }),
  };
});

export const useProject = () => useProjectStore((s) => s.project);
export const useFrameRate = () => useProjectStore((s) => s.project.settings.frameRate);
