import { useEffect } from "react";
import { togglePlayback } from "@/features/preview/playbackActions";
import { useProjectStore } from "@/store/projectStore";
import { useSelectionStore } from "@/store/selectionStore";
import { useTimelineStore } from "@/store/timelineStore";
import { projectDuration } from "@/timeline/operations";
import { openProject, saveProject, saveProjectAs } from "@/features/project/projectActions";
import { useProjectUi } from "@/features/project/projectUi";
import {
  addMarkerAtPlayhead,
  addTextAtPlayhead,
  jumpToMarker,
  deleteSelected,
  duplicateSelected,
  jumpToEdge,
  selectAllClips,
  splitAtPlayhead,
} from "./actions";

/** Keyboard shortcuts, listed for the help popover and documentation. */
export const SHORTCUTS: readonly (readonly [keys: string, action: string])[] = [
  ["Ctrl+N", "New project"],
  ["Ctrl+O", "Open project"],
  ["Ctrl+S", "Save project"],
  ["Ctrl+Shift+S", "Save project as"],
  ["Space", "Play / pause"],
  ["S  /  Ctrl+B", "Split at playhead (selected clips, or all under it)"],
  ["Delete  /  Backspace", "Delete selected clips"],
  ["Ctrl+D", "Duplicate selected clips"],
  ["Ctrl+A", "Select all clips"],
  ["Esc", "Clear selection / cancel a drag"],
  ["Ctrl+Z", "Undo"],
  ["Ctrl+Y  /  Ctrl+Shift+Z", "Redo"],
  ["← / →", "Playhead one frame back / forward"],
  ["Shift+← / →", "Playhead one second back / forward"],
  ["↑ / ↓", "Playhead to previous / next clip edge"],
  ["Home / End", "Playhead to start / end"],
  ["T", "Add text at playhead"],
  ["M", "Add marker at playhead"],
  ["Shift+↑ / ↓", "Playhead to previous / next marker"],
  ["N", "Toggle snapping (hold Alt while dragging to invert)"],
  ["= / -", "Zoom in / out (or Ctrl+mouse wheel)"],
];

const ZOOM_STEP = 1.25;

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

/** Installs the editor's global keyboard shortcuts. Ignored while typing in a field. */
export function useTimelineShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTypingTarget(e.target)) return;
      const ctrl = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const project = useProjectStore.getState();
      const view = useTimelineStore.getState();
      let handled = true;

      // File shortcuts work even while dragging (they don't edit the timeline).
      if (ctrl && key === "n") {
        useProjectUi.getState().show("new");
        e.preventDefault();
        return;
      }
      if (ctrl && key === "o") {
        void openProject();
        e.preventDefault();
        return;
      }
      if (ctrl && key === "s") {
        void (e.shiftKey ? saveProjectAs() : saveProject());
        e.preventDefault();
        return;
      }

      if (key === " " && !ctrl) {
        if (!e.repeat) togglePlayback();
      } else if (ctrl && key === "z" && !e.shiftKey) project.undo();
      else if (ctrl && (key === "y" || (key === "z" && e.shiftKey))) project.redo();
      else if (view.draft) handled = false; // no edits while a drag is in progress
      else if (ctrl && key === "d") duplicateSelected();
      else if (ctrl && key === "a") selectAllClips();
      else if ((ctrl && key === "b") || (!ctrl && key === "s")) splitAtPlayhead();
      else if (ctrl) handled = false;
      else if (key === "delete" || key === "backspace") deleteSelected();
      else if (key === "escape") useSelectionStore.getState().select(null);
      else if (key === "arrowleft") view.stepFrames(e.shiftKey ? -project.project.settings.frameRate : -1);
      else if (key === "arrowright") view.stepFrames(e.shiftKey ? project.project.settings.frameRate : 1);
      else if (key === "arrowup") (e.shiftKey ? jumpToMarker(-1) : jumpToEdge(-1));
      else if (key === "arrowdown") (e.shiftKey ? jumpToMarker(1) : jumpToEdge(1));
      else if (key === "m") addMarkerAtPlayhead();
      else if (key === "home") view.setPlayhead(0);
      else if (key === "end") view.setPlayhead(projectDuration(project.project));
      else if (key === "t") addTextAtPlayhead();
      else if (key === "n") view.toggleSnapping();
      else if (key === "=" || key === "+") view.setZoom(view.pxPerSecond * ZOOM_STEP);
      else if (key === "-") view.setZoom(view.pxPerSecond / ZOOM_STEP);
      else handled = false;

      if (handled) e.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
