import { useState } from "react";
import { Icon, type IconName } from "@/components/ui";
import { cn } from "@/lib/cn";
import { thumbnailUrl } from "@/lib/tauri/commands";
import type { MediaAsset, MediaKind } from "@/types/media";

export const KIND_ICON: Record<MediaKind, IconName> = { video: "film", audio: "music", image: "image" };

interface MediaThumbnailProps {
  asset: MediaAsset;
  className?: string;
}

/** The generated JPEG thumbnail, or a kind icon when there is none (audio, failures). */
export function MediaThumbnail({ asset, className }: MediaThumbnailProps) {
  const [broken, setBroken] = useState(false);
  const src = asset.thumbnailPath && !broken ? thumbnailUrl(asset.thumbnailPath) : null;

  return (
    <div className={cn("relative flex items-center justify-center overflow-hidden bg-app", className)}>
      {src ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setBroken(true)}
          className="h-full w-full object-contain"
        />
      ) : (
        <Icon
          name={KIND_ICON[asset.kind]}
          size={22}
          className={asset.kind === "audio" ? "text-track-audio/80" : "text-fg-subtle"}
        />
      )}
    </div>
  );
}
