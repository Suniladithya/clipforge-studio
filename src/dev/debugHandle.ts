/** Dev-only handle for end-to-end tests driven over the WebView2 debug port. */
import { getPlaybackEngine } from "@/playback/engine";
import { useMediaStore } from "@/store/mediaStore";
import { usePlaybackStore } from "@/store/playbackStore";
import { useProjectStore } from "@/store/projectStore";
import { useSelectionStore } from "@/store/selectionStore";
import { useTimelineStore } from "@/store/timelineStore";
import { validateProject } from "@/timeline/operations";

export function installDebugHandle(): void {
  Object.assign(window, {
    __clipforge: {
      project: useProjectStore,
      timeline: useTimelineStore,
      selection: useSelectionStore,
      media: useMediaStore,
      playback: usePlaybackStore,
      engine: () => getPlaybackEngine().stats(),
      validateProject,
    },
  });
}
