import { useMemo } from "react";
import { SearchInput, SegmentedControl } from "@/components/ui";
import { type KindFilter, useMediaStore } from "@/store/mediaStore";

const FILTERS: readonly KindFilter[] = ["all", "video", "audio", "image"];
const FILTER_LABEL: Record<KindFilter, string> = { all: "All", video: "Video", audio: "Audio", image: "Image" };

export function MediaToolbar() {
  const assets = useMediaStore((s) => s.assets);
  const query = useMediaStore((s) => s.query);
  const kindFilter = useMediaStore((s) => s.kindFilter);
  const setQuery = useMediaStore((s) => s.setQuery);
  const setKindFilter = useMediaStore((s) => s.setKindFilter);

  const counts = useMemo(() => {
    const c: Record<KindFilter, number> = { all: assets.length, video: 0, audio: 0, image: 0 };
    for (const a of assets) c[a.kind]++;
    return c;
  }, [assets]);

  return (
    <div className="flex shrink-0 flex-col gap-2 border-b border-border px-2 py-2">
      <SearchInput label="Search media" placeholder="Search media" value={query} onValueChange={setQuery} />
      <SegmentedControl
        label="Filter by type"
        size="sm"
        value={kindFilter}
        options={FILTERS}
        onValueChange={setKindFilter}
        getLabel={(f) => `${FILTER_LABEL[f]} ${counts[f]}`}
      />
    </div>
  );
}
