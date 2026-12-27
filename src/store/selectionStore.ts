import { create } from "zustand";

/**
 * What the inspector shows and what edit shortcuts act on. One kind of thing
 * is selected at a time; clips can be multi-selected.
 */
export type Selection =
  | { kind: "track"; id: string }
  | { kind: "asset"; id: number }
  | { kind: "clips"; ids: readonly string[] }
  | null;

export type ClipSelectMode = "replace" | "toggle" | "add";

const NO_CLIPS: readonly string[] = [];

interface SelectionState {
  selection: Selection;
  select: (selection: Selection) => void;
  /** Clears the selection only if it currently points at this item. */
  clearIf: (kind: "track" | "asset", id: string | number) => void;
  selectClips: (ids: readonly string[], mode?: ClipSelectMode) => void;
  /** Drops clip ids that no longer exist (after delete/undo). */
  pruneClips: (exists: (id: string) => boolean) => void;
}

export const useSelectionStore = create<SelectionState>()((set, get) => ({
  selection: null,
  select: (selection) => set({ selection }),
  clearIf: (kind, id) => {
    const current = get().selection;
    if (current && current.kind === kind && current.id === id) set({ selection: null });
  },
  selectClips: (ids, mode = "replace") => {
    const current = selectedClipIds(get().selection);
    let next: readonly string[];
    if (mode === "replace") next = [...new Set(ids)];
    else if (mode === "add") next = [...new Set([...current, ...ids])];
    else {
      const set_ = new Set(current);
      for (const id of ids) {
        if (set_.has(id)) set_.delete(id);
        else set_.add(id);
      }
      next = [...set_];
    }
    set({ selection: next.length > 0 ? { kind: "clips", ids: next } : null });
  },
  pruneClips: (exists) => {
    const sel = get().selection;
    if (sel?.kind !== "clips") return;
    const kept = sel.ids.filter(exists);
    if (kept.length !== sel.ids.length) set({ selection: kept.length > 0 ? { kind: "clips", ids: kept } : null });
  },
}));

export function selectedClipIds(selection: Selection): readonly string[] {
  return selection?.kind === "clips" ? selection.ids : NO_CLIPS;
}

/** Hook: the selected clip ids (stable empty array when none). */
export function useSelectedClipIds(): readonly string[] {
  return useSelectionStore((s) => selectedClipIds(s.selection));
}
