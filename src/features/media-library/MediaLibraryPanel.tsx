import { memo, type ReactNode } from "react";
import { EmptyState, Icon, IconButton, Notice, Panel, PanelHeader, ScrollArea } from "@/components/ui";
import { isTauri } from "@/lib/tauri/commands";
import { useMediaStore } from "@/store/mediaStore";
import { ImportProgress } from "./ImportProgress";
import { MediaGrid } from "./MediaGrid";
import { MediaToolbar } from "./MediaToolbar";
import { useMediaBridge } from "./useMediaBridge";

export const MediaLibraryPanel = memo(function MediaLibraryPanel({ tabs, hidden = false }: { tabs?: ReactNode; hidden?: boolean }) {
  useMediaBridge();
  const pickAndImport = useMediaStore((s) => s.pickAndImport);
  const notices = useMediaStore((s) => s.notices);
  const dismissNotice = useMediaStore((s) => s.dismissNotice);
  const dragActive = useMediaStore((s) => s.dragActive);
  const desktop = isTauri();

  return (
    <Panel label="Media library" className={hidden ? "hidden" : "relative h-full"}>
      <PanelHeader
        title="Media"
        icon="film"
        tabs={tabs}
        actions={
          <IconButton
            icon="import"
            label="Import media"
            title={desktop ? "Import media files" : "Import needs the desktop app"}
            disabled={!desktop}
            onClick={() => void pickAndImport()}
          />
        }
      />

      {desktop ? (
        <>
          <MediaToolbar />
          <ImportProgress />
          {notices.length > 0 && (
            <div className="flex shrink-0 flex-col gap-1.5 border-b border-border p-2">
              {notices.map((n) => (
                <Notice
                  key={n.id}
                  tone={n.tone}
                  title={n.title}
                  details={n.details}
                  onDismiss={() => dismissNotice(n.id)}
                />
              ))}
            </div>
          )}
          <ScrollArea className="flex flex-col">
            <MediaGrid />
          </ScrollArea>
        </>
      ) : (
        <ScrollArea className="flex">
          <EmptyState
            className="m-auto"
            icon="film"
            title="Desktop app required"
            description="Media import runs in the Rust backend. Start the app with npm run app:dev."
          />
        </ScrollArea>
      )}

      {dragActive && (
        <div className="pointer-events-none absolute inset-0 z-50 flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-accent bg-panel/90 text-accent">
          <Icon name="import" size={26} />
          <p className="text-[13px] font-medium">Drop to import</p>
          <p className="px-6 text-center text-2xs text-fg-muted">Video, audio and image files. Originals stay where they are.</p>
        </div>
      )}
    </Panel>
  );
});
