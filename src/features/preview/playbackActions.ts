/** Transport actions shared by the buttons and keyboard shortcuts. */
import { exportFrame } from "@/lib/tauri/commands";
import { playbackRange } from "@/playback/compositor";
import { buildFramePlan } from "@/render/export";
import { useMediaStore } from "@/store/mediaStore";
import { usePlaybackStore } from "@/store/playbackStore";
import { useProjectStore } from "@/store/projectStore";
import { selectedClipIds, useSelectionStore } from "@/store/selectionStore";
import { useTimelineStore } from "@/store/timelineStore";
import { formatTicksTimecode } from "@/timeline/time";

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

/**
 * Renders the frame under the playhead with the final renderer (FFmpeg, original
 * media, full output resolution) and saves it as a PNG the user picks.
 */
export async function exportCurrentFrame(): Promise<string | null> {
  usePlaybackStore.getState().setPlaying(false);
  const project = useProjectStore.getState().project;
  const t = useTimelineStore.getState().playhead;
  const assets = new Map(useMediaStore.getState().assets.map((a) => [a.id, a]));
  const { plan, frame } = await buildFramePlan(project, t, assets);
  const name = `${project.name} ${formatTicksTimecode(t, project.settings.frameRate).replace(/:/g, "-")}`;
  return exportFrame(plan, frame, name);
}
