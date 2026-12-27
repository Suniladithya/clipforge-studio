import { create } from "zustand";

/** What the inspector shows. One thing is selected at a time across the editor. */
export type Selection = { kind: "track"; id: string } | { kind: "asset"; id: number } | null;

interface SelectionState {
  selection: Selection;
  select: (selection: Selection) => void;
  /** Clears the selection only if it currently points at this item. */
  clearIf: (kind: "track" | "asset", id: string | number) => void;
}

export const useSelectionStore = create<SelectionState>()((set, get) => ({
  selection: null,
  select: (selection) => set({ selection }),
  clearIf: (kind, id) => {
    const current = get().selection;
    if (current && current.kind === kind && current.id === id) set({ selection: null });
  },
}));
