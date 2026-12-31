/**
 * Which project dialog is open, and the "unsaved changes" question as a
 * promise (so actions can simply `await askUnsaved()`).
 */
import { create } from "zustand";

export type ProjectDialog = "new" | "recent" | "missing" | "saveTemplate" | null;
export type UnsavedChoice = "save" | "discard" | "cancel";

interface ProjectUiState {
  dialog: ProjectDialog;
  /** Set while the unsaved-changes question is shown. */
  unsaved: { action: string; resolve: (c: UnsavedChoice) => void } | null;
  /** Missing media already reported for this project (the dialog opens once per open). */
  missingShownFor: number | null;
  show: (dialog: ProjectDialog) => void;
}

export const useProjectUi = create<ProjectUiState>()((set) => ({
  dialog: null,
  unsaved: null,
  missingShownFor: null,
  show: (dialog) => set({ dialog }),
}));

/** Asks Save / Don't save / Cancel before `action` (e.g. "opening another project"). */
export function askUnsaved(action: string): Promise<UnsavedChoice> {
  return new Promise((resolve) => {
    useProjectUi.getState().unsaved?.resolve("cancel");
    useProjectUi.setState({
      unsaved: {
        action,
        resolve: (c) => {
          useProjectUi.setState({ unsaved: null });
          resolve(c);
        },
      },
    });
  });
}
