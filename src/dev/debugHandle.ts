/** Dev-only handle for end-to-end tests driven over the WebView2 debug port. */
import { getPlaybackEngine } from "@/playback/engine";
import { useMediaStore } from "@/store/mediaStore";
import { usePlaybackStore } from "@/store/playbackStore";
import { useProjectStore } from "@/store/projectStore";
import { useSelectionStore } from "@/store/selectionStore";
import { useTimelineStore } from "@/store/timelineStore";
import * as effects from "@/effects/registry";
import * as evaluate from "@/render/evaluate";
import { buildExportPlan, buildFramePlan } from "@/render/export";
import { useExportStore } from "@/store/exportStore";
import { renderFrame } from "@/lib/tauri/commands";
import * as ops from "@/timeline/operations";
import { validateProject } from "@/timeline/operations";
import * as commands from "@/timeline/commands";
import * as srt from "@/timeline/srt";
import * as subtitles from "@/timeline/subtitles";
import * as tauri from "@/lib/tauri/commands";
import { useLayoutStore } from "@/store/layoutStore";
import { useProjectPrefs } from "@/store/projectStore";
import { useWaveformStore } from "@/store/waveformStore";

export function installDebugHandle(): void {
  Object.assign(window, {
    __clipforge: {
      project: useProjectStore,
      timeline: useTimelineStore,
      selection: useSelectionStore,
      media: useMediaStore,
      playback: usePlaybackStore,
      engine: () => getPlaybackEngine().stats(),
      engineRef: () => getPlaybackEngine(),
      ops,
      effects,
      evaluate,
      buildFramePlan,
      buildExportPlan,
      exports: useExportStore,
      renderFrame,
      validateProject,
      commands,
      srt,
      subtitles,
      tauri,
      layout: useLayoutStore,
      prefs: useProjectPrefs,
      waveforms: useWaveformStore,
    },
  });
}
