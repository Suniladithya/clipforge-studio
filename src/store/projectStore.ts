import { create } from "zustand";
import { errorMessage } from "@/types/system";
import type { TimelineCommand } from "@/timeline/history";
import { emptyHistory, executeCommand, redo, undo, type History } from "@/timeline/history";
import type { Project } from "@/timeline/model";
import { createProject } from "@/timeline/operations";
import { parseProjectDocument, toDocument } from "@/timeline/serialize";
import { isTauri, loadProject, saveProject } from "@/lib/tauri/commands";
import { useSelectionStore } from "./selectionStore";

export type SaveState = "saved" | "pending" | "saving" | "error";

/**
 * The open project (timeline document) and its undo history. Every change
 * goes through `execute(command)`, so every edit is undoable and autosaved.
 */
interface ProjectState {
  project: Project;
  history: History;
  /** False until the saved project has been loaded from the database. */
  loaded: boolean;
  /** Set when the saved document could not be read. */
  loadError: string | null;
  saveState: SaveState;
  saveError: string | null;

  /** Runs an edit. Returns false if it changed nothing (not recorded). */
  execute: (command: TimelineCommand) => boolean;
  undo: () => void;
  redo: () => void;
  load: () => Promise<void>;
  /** Saves immediately if there are unsaved changes. */
  flush: () => Promise<void>;
}

const SAVE_DEBOUNCE_MS = 400;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let saving: Promise<void> | null = null;

export const useProjectStore = create<ProjectState>()((set, get) => {
  const afterChange = () => {
    const { project } = get();
    useSelectionStore.getState().pruneClips((id) => id in project.clips);
    const sel = useSelectionStore.getState().selection;
    if (sel?.kind === "track" && !project.tracks.some((t) => t.id === sel.id)) {
      useSelectionStore.getState().select(null);
    }
    scheduleSave();
  };

  const scheduleSave = () => {
    if (!get().loaded || !isTauri()) return;
    set({ saveState: "pending" });
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void get().flush(), SAVE_DEBOUNCE_MS);
  };

  return {
    project: createProject("Untitled Project"),
    history: emptyHistory(),
    loaded: false,
    loadError: null,
    saveState: "saved",
    saveError: null,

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

    load: async () => {
      if (!isTauri()) {
        set({ loaded: true });
        return;
      }
      try {
        const record = await loadProject();
        if (record.document === null) {
          set({ project: createProject(record.name), loaded: true });
          return;
        }
        const parsed = parseProjectDocument(record.document);
        if (parsed.ok) {
          set({ project: parsed.project, loaded: true });
        } else {
          // Keep the unreadable document on disk until the user edits; tell them.
          set({
            project: createProject(record.name),
            loaded: true,
            loadError: `The saved timeline could not be read (${parsed.error}). A new empty timeline was started; it replaces the saved one when you make an edit.`,
          });
        }
      } catch (e) {
        set({ loaded: true, loadError: `Could not load the project: ${errorMessage(e)}` });
      }
    },

    flush: async () => {
      clearTimeout(saveTimer);
      if (saving) await saving; // keep saves in order
      if (get().saveState !== "pending" && get().saveState !== "error") return;
      const project = get().project;
      set({ saveState: "saving" });
      saving = saveProject(toDocument(project))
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
  };
});

export const useProject = () => useProjectStore((s) => s.project);
export const useFrameRate = () => useProjectStore((s) => s.project.settings.frameRate);
