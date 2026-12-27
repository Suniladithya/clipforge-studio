import { memo } from "react";
import { Button, EmptyState, IconButton, Panel, PanelHeader, ScrollArea } from "@/components/ui";

const IMPORT_PENDING = "Media import is the next milestone";

export const MediaLibraryPanel = memo(function MediaLibraryPanel() {
  return (
    <Panel label="Media library" className="h-full">
      <PanelHeader
        title="Media"
        icon="film"
        actions={<IconButton icon="import" label="Import media" title={IMPORT_PENDING} disabled />}
      />
      <ScrollArea className="flex">
        <EmptyState
          className="m-auto"
          icon="film"
          title="No media in this project"
          description="Video, audio and image files you import will appear here. Files are analysed locally with FFprobe; nothing is uploaded."
          action={
            <Button size="sm" icon="import" disabled title={IMPORT_PENDING}>
              Import media
            </Button>
          }
        />
      </ScrollArea>
    </Panel>
  );
});
