/** Dev-only handle for end-to-end tests driven over the WebView2 debug port. */
import { useMediaStore } from "@/store/mediaStore";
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
      validateProject,
    },
  });
}
