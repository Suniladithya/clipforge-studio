import { useCallback, useMemo } from "react";
import { Button, EmptyState } from "@/components/ui";
import { filterAssets, useMediaStore } from "@/store/mediaStore";
import { useSelectionStore } from "@/store/selectionStore";
import { MediaCard } from "./MediaCard";

export function MediaGrid() {
  const assets = useMediaStore((s) => s.assets);
  const loaded = useMediaStore((s) => s.loaded);
  const query = useMediaStore((s) => s.query);
  const kindFilter = useMediaStore((s) => s.kindFilter);
  const remove = useMediaStore((s) => s.remove);
  const pickAndImport = useMediaStore((s) => s.pickAndImport);
  const setQuery = useMediaStore((s) => s.setQuery);
  const setKindFilter = useMediaStore((s) => s.setKindFilter);
  const selectedId = useSelectionStore((s) => (s.selection?.kind === "asset" ? s.selection.id : null));
  const select = useSelectionStore((s) => s.select);

  const visible = useMemo(() => filterAssets(assets, query, kindFilter), [assets, query, kindFilter]);
  const onSelect = useCallback((id: number) => select({ kind: "asset", id }), [select]);
  const onRemove = useCallback((id: number) => void remove([id]), [remove]);

  if (!loaded) return null;

  if (assets.length === 0) {
    return (
      <EmptyState
        className="m-auto"
        icon="import"
        title="No media in this project"
        description="Drop video, audio or image files here, or use Import. Files are analysed on this computer and never uploaded or modified."
        action={
          <Button size="sm" icon="import" onClick={() => void pickAndImport()}>
            Import media
          </Button>
        }
      />
    );
  }

  if (visible.length === 0) {
    return (
      <EmptyState
        className="m-auto"
        icon="search"
        title="No matching media"
        action={
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setQuery("");
              setKindFilter("all");
            }}
          >
            Clear filters
          </Button>
        }
      />
    );
  }

  return (
    <ul
      aria-label="Imported media"
      className="grid gap-2 p-2"
      style={{ gridTemplateColumns: "repeat(auto-fill, minmax(112px, 1fr))" }}
    >
      {visible.map((asset) => (
        <MediaCard
          key={asset.id}
          asset={asset}
          selected={asset.id === selectedId}
          onSelect={onSelect}
          onRemove={onRemove}
        />
      ))}
    </ul>
  );
}
