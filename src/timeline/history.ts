/**
 * Undo/redo with the command pattern. A command is a named, pure
 * transformation of the project. Executing one records the project before
 * and after; because projects are immutable and structurally shared, each
 * entry costs only the objects that actually changed.
 */
import type { Project } from "./model";

export interface TimelineCommand {
  /** Shown in Undo/Redo tooltips, e.g. "Move clip". */
  readonly label: string;
  /**
   * Consecutive commands with the same key within MERGE_WINDOW_MS become one
   * undo step (e.g. typing in a text clip).
   */
  readonly mergeKey?: string | undefined;
  execute(project: Project): Project;
}

export interface HistoryEntry {
  label: string;
  mergeKey: string | undefined;
  at: number;
  before: Project;
  after: Project;
}

export interface History {
  past: HistoryEntry[];
  future: HistoryEntry[];
}

export const HISTORY_LIMIT = 200;
export const MERGE_WINDOW_MS = 1000;

export const emptyHistory = (): History => ({ past: [], future: [] });

export interface HistoryResult {
  project: Project;
  history: History;
  /** False when the command changed nothing (nothing was recorded). */
  changed: boolean;
}

export function executeCommand(
  project: Project,
  history: History,
  command: TimelineCommand,
  now: number = Date.now(),
): HistoryResult {
  const after = command.execute(project);
  if (after === project) return { project, history, changed: false };

  const last = history.past.at(-1);
  if (last && command.mergeKey && last.mergeKey === command.mergeKey && now - last.at < MERGE_WINDOW_MS) {
    const merged: HistoryEntry = { ...last, after, at: now };
    return { project: after, history: { past: [...history.past.slice(0, -1), merged], future: [] }, changed: true };
  }

  const entry: HistoryEntry = { label: command.label, mergeKey: command.mergeKey, at: now, before: project, after };
  const past = [...history.past, entry].slice(-HISTORY_LIMIT);
  return { project: after, history: { past, future: [] }, changed: true };
}

export function undo(project: Project, history: History): HistoryResult {
  const entry = history.past.at(-1);
  if (!entry) return { project, history, changed: false };
  return {
    project: entry.before,
    history: { past: history.past.slice(0, -1), future: [entry, ...history.future] },
    changed: true,
  };
}

export function redo(project: Project, history: History): HistoryResult {
  const [entry, ...rest] = history.future;
  if (!entry) return { project, history, changed: false };
  return { project: entry.after, history: { past: [...history.past, entry], future: rest }, changed: true };
}
