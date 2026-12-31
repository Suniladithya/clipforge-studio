import { EditorLayout } from "@/components/layout/EditorLayout";
import { ContextMenuHost } from "@/components/ui";
import { ExportDialog } from "@/features/export/ExportDialog";
import { ExportStatus } from "@/features/export/ExportStatus";
import { useExportBridge } from "@/features/export/useExportBridge";
import { InspectorPanel } from "@/features/inspector/InspectorPanel";
import { PreviewPanel } from "@/features/preview/PreviewPanel";
import { ProjectDialogs } from "@/features/project/ProjectDialogs";
import { ProjectLoadNotice } from "@/features/project/ProjectLoadNotice";
import { useProjectBridge } from "@/features/project/useProjectBridge";
import { StatusBar } from "@/features/status-bar/StatusBar";
import { LeftPanel } from "@/features/subtitles/LeftPanel";
import { AssetDragGhost } from "@/features/timeline/TimelineOverlays";
import { TimelinePanel } from "@/features/timeline/TimelinePanel";
import { TopBar } from "@/features/topbar/TopBar";

/** Composes the workspace. Each region owns its own state via Zustand stores. */
export function App() {
  useProjectBridge();
  useExportBridge();
  return (
    <>
      <EditorLayout
        topBar={<TopBar />}
        left={<LeftPanel />}
        center={<PreviewPanel />}
        right={<InspectorPanel />}
        bottom={<TimelinePanel />}
        statusBar={<StatusBar />}
      />
      <ProjectLoadNotice />
      <ContextMenuHost />
      <AssetDragGhost />
      <ExportDialog />
      <ExportStatus />
      <ProjectDialogs />
    </>
  );
}
