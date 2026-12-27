/** Transport actions shared by the buttons and keyboard shortcuts. */
import { playbackRange } from "@/playback/compositor";
import { usePlaybackStore } from "@/store/playbackStore";
import { useProjectStore } from "@/store/projectStore";
import { selectedClipIds, useSelectionStore } from "@/store/selectionStore";

/** Whether there is anything to play in the current scope. */
export function canPlay(): boolean {
  const { scope } = usePlaybackStore.getState();
  const solo = scope === "selection" ? new Set(selectedClipIds(useSelectionStore.getState().selection)) : null;
  const range = playbackRange(useProjectStore.getState().project, solo);
  return range.end > range.start;
}

export function togglePlayback(): void {
  const s = usePlaybackStore.getState();
  if (s.playing) s.setPlaying(false);
  else if (canPlay()) s.setPlaying(true);
}

/** "Preview selected clips": plays only the selection's span, nothing else. */
export function toggleSoloSelection(): void {
  const s = usePlaybackStore.getState();
  s.setScope(s.scope === "selection" ? "timeline" : "selection");
}
