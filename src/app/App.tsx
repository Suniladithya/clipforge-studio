import { EditorLayout } from "@/components/layout/EditorLayout";
import { InspectorPanel } from "@/features/inspector/InspectorPanel";
import { MediaLibraryPanel } from "@/features/media-library/MediaLibraryPanel";
import { PreviewPanel } from "@/features/preview/PreviewPanel";
import { StatusBar } from "@/features/status-bar/StatusBar";
import { TimelinePanel } from "@/features/timeline/TimelinePanel";
import { TopBar } from "@/features/topbar/TopBar";

/** Composes the workspace. Each region owns its own state via Zustand stores. */
export function App() {
  return (
    <EditorLayout
      topBar={<TopBar />}
      left={<MediaLibraryPanel />}
      center={<PreviewPanel />}
      right={<InspectorPanel />}
      bottom={<TimelinePanel />}
      statusBar={<StatusBar />}
    />
  );
}
