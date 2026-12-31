import { memo } from "react";
import { cn } from "@/lib/cn";
import { MediaLibraryPanel } from "@/features/media-library/MediaLibraryPanel";
import { useLayoutStore } from "@/store/layoutStore";
import { SubtitlesPanel } from "./SubtitlesPanel";

/** The left region: the media library or the subtitle editor (the library stays mounted so imports keep updating). */
export const LeftPanel = memo(function LeftPanel() {
  const tab = useLayoutStore((s) => s.leftTab);
  const tabs = <LeftTabs />;
  return (
    <>
      <MediaLibraryPanel tabs={tabs} hidden={tab !== "media"} />
      {tab === "subtitles" && <SubtitlesPanel tabs={tabs} />}
    </>
  );
});

function LeftTabs() {
  const tab = useLayoutStore((s) => s.leftTab);
  const setTab = useLayoutStore((s) => s.setLeftTab);
  return (
    <div role="tablist" aria-label="Left panel" className="-ml-1 flex h-full items-stretch gap-1">
      {(["media", "subtitles"] as const).map((t) => (
        <button
          key={t}
          type="button"
          role="tab"
          aria-selected={tab === t}
          onClick={() => setTab(t)}
          className={cn(
            "border-b-2 px-1.5 text-xs font-semibold tracking-wide uppercase transition-colors",
            tab === t ? "border-accent text-fg" : "border-transparent text-fg-subtle hover:text-fg-muted",
          )}
        >
          {t === "media" ? "Media" : "Subtitles"}
        </button>
      ))}
    </div>
  );
}
