import { memo } from "react";
import { Icon, openContextMenu, type IconName } from "@/components/ui";
import { cn } from "@/lib/cn";
import { thumbnailUrl } from "@/lib/tauri/commands";
import type { Clip, MediaAsset } from "@/timeline/model";
import { TRIM_HANDLE_PX } from "./constants";
import { beginClipPointer, beginTrim } from "./interactions";
import { clipMenu } from "./menus";

const KIND_STYLE: Record<Clip["kind"], { color: string; icon: IconName }> = {
  video: { color: "var(--color-track-video)", icon: "film" },
  audio: { color: "var(--color-track-audio)", icon: "music" },
  image: { color: "var(--color-track-image)", icon: "image" },
  text: { color: "var(--color-track-text)", icon: "text" },
};

interface ClipViewProps {
  clip: Clip;
  /** Pixels per tick. */
  ppt: number;
  height: number;
  selected: boolean;
  locked: boolean;
  /** The source asset; undefined for text clips and for offline media. */
  asset: MediaAsset | undefined;
}

/**
 * One clip on a lane. Memoised on props: projects are structurally shared,
 * so only clips an edit actually changed re-render.
 */
export const ClipView = memo(function ClipView({ clip, ppt, height, selected, locked, asset }: ClipViewProps) {
  const left = clip.start * ppt;
  const width = Math.max(2, clip.duration * ppt);
  const style = KIND_STYLE[clip.kind];
  const offline = clip.kind !== "text" && (!asset || asset.missing);
  const showHandles = !locked && width >= TRIM_HANDLE_PX * 3;
  const thumb = asset?.thumbnailPath && clip.kind !== "audio" ? thumbnailUrl(asset.thumbnailPath) : null;
  const label = clip.kind === "text" ? clip.text.content || "Text" : clip.name;

  return (
    <div
      role="button"
      tabIndex={-1}
      aria-pressed={selected}
      aria-label={`${clip.kind} clip ${label}`}
      data-clip-id={clip.id}
      title={offline ? `${clip.name}: media offline (removed from the library or missing on disk)` : label}
      onPointerDown={(e) => beginClipPointer(e, clip.id)}
      onContextMenu={(e) => openContextMenu(e, clipMenu(clip.id))}
      className={cn(
        "absolute top-0.5 overflow-hidden rounded-[4px] border",
        locked ? "cursor-default" : "cursor-grab",
        selected ? "z-10 border-white shadow-[0_0_0_1px_white]" : "border-black/40",
      )}
      style={{
        left,
        width,
        height: height - 5,
        background: offline
          ? "repeating-linear-gradient(135deg, #7f1d1d 0 6px, #450a0a 6px 12px)"
          : `color-mix(in srgb, ${style.color} 38%, var(--color-panel))`,
        contain: "strict",
      }}
    >
      {thumb && height >= 40 && (
        <div
          className="absolute inset-x-0 bottom-0 opacity-60"
          style={{
            top: 16,
            backgroundImage: `url("${thumb}")`,
            backgroundSize: "auto 100%",
            backgroundRepeat: "repeat-x",
          }}
        />
      )}
      <div className="relative flex h-4 items-center gap-1 px-1.5" style={{ background: style.color }}>
        <Icon name={offline ? "fileMissing" : style.icon} size={10} className="shrink-0 text-black/70" />
        <span className="truncate text-[10px] font-medium text-black/85">{offline ? `Offline · ${label}` : label}</span>
      </div>

      {showHandles && (
        <>
          <div
            aria-hidden
            onPointerDown={(e) => beginTrim(e, clip.id, "start")}
            className="absolute inset-y-0 left-0 cursor-ew-resize hover:bg-white/40"
            style={{ width: TRIM_HANDLE_PX }}
          />
          <div
            aria-hidden
            onPointerDown={(e) => beginTrim(e, clip.id, "end")}
            className="absolute inset-y-0 right-0 cursor-ew-resize hover:bg-white/40"
            style={{ width: TRIM_HANDLE_PX }}
          />
        </>
      )}
    </div>
  );
});
