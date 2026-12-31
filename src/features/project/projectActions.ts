/**
 * Project file actions (New, Open, Save, Save As, templates, relinking),
 * shared by the File menu, keyboard shortcuts and dialogs. Anything that
 * replaces the open project first deals with unsaved changes.
 */
import { discardProjectChanges, saveTemplate } from "@/lib/tauri/commands";
import { useExportStore } from "@/store/exportStore";
import { useMediaStore } from "@/store/mediaStore";
import { useProjectPrefs, useProjectStore } from "@/store/projectStore";
import { errorMessage } from "@/types/system";
import { askUnsaved, useProjectUi } from "./projectUi";
import { templateFrom } from "./templates";

const store = () => useProjectStore.getState();

/**
 * Makes sure leaving the open project loses nothing the user wants: saves
 * silently when autosave is on and the project has a file, otherwise asks.
 * Resolves false if the user cancelled (or saving failed).
 */
export async function confirmLeave(action: string): Promise<boolean> {
  const s = store();
  await s.flush();
  if (!s.dirty) return true;
  if (useProjectPrefs.getState().autosave && s.filePath) return s.saveFile(false);
  const choice = await askUnsaved(action);
  if (choice === "cancel") return false;
  if (choice === "save") return store().saveFile(false);
  // Don't save: forget the edits, so they aren't offered back as a recovery later.
  try {
    await discardProjectChanges();
  } catch {
    // The edits stay in the working copy; harmless.
  }
  return true;
}

export async function newProject(templateDocument: string | null = null): Promise<boolean> {
  if (!(await confirmLeave("starting a new project"))) return false;
  return store().newProject(templateDocument);
}

export async function openProject(): Promise<boolean> {
  if (!(await confirmLeave("opening another project"))) return false;
  return store().openDialog();
}

export async function openRecent(id: number): Promise<boolean> {
  if (id === store().projectId) return true;
  if (!(await confirmLeave("opening another project"))) return false;
  return store().openRecent(id);
}

export function saveProject(): Promise<boolean> {
  return store().saveFile(false);
}

export function saveProjectAs(): Promise<boolean> {
  return store().saveFile(true);
}

/** Saves the open project (without media) as a user template. */
export async function saveAsTemplate(name: string): Promise<string | null> {
  try {
    await saveTemplate(name, templateFrom(store().project, useExportStore.getState().options));
    return null;
  } catch (e) {
    return errorMessage(e);
  }
}

export function missingAssets() {
  return useMediaStore.getState().assets.filter((a) => a.missing);
}

/** Opens the missing-media dialog once per opened project, if any file is missing. */
export function reportMissingMedia(): void {
  const id = store().projectId;
  const ui = useProjectUi.getState();
  if (id === null || ui.missingShownFor === id || !useMediaStore.getState().loaded) return;
  useProjectUi.setState({ missingShownFor: id });
  // Files referenced by clips matter; unused library items too, but less.
  if (missingAssets().length > 0 && ui.dialog === null) ui.show("missing");
}
