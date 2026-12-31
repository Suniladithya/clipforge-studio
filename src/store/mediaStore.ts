import { create } from "zustand";
import {
  importMedia,
  listMedia,
  pickMediaFiles,
  relinkFolder,
  relinkMedia,
  removeMedia,
  requestReverse,
  retryMedia,
  retryProxy,
} from "@/lib/tauri/commands";
import type { MediaAsset, MediaKind, RejectedFile } from "@/types/media";
import { errorMessage } from "@/types/system";
import { useSelectionStore } from "./selectionStore";
import { useWaveformStore } from "./waveformStore";

export type KindFilter = "all" | MediaKind;

export interface Notice {
  id: number;
  tone: "error" | "warning";
  title: string;
  details: string[];
}

/** Progress of the current import batch; null when nothing is processing. */
export interface ImportBatch {
  total: number;
  done: number;
}

interface MediaState {
  assets: MediaAsset[];
  loaded: boolean;
  /** The open project's id: events for other projects' assets are ignored. */
  projectId: number | null;
  /** Switches to another project's library (reloads it). */
  setProject: (id: number) => Promise<void>;
  /** Asks for a missing file's new location. Resolves true if relinked. */
  relink: (id: number) => Promise<boolean>;
  /** Asks for a folder and relinks the missing files found in it. Resolves the count relinked, or null if cancelled. */
  relinkFolder: () => Promise<{ relinked: number; notFound: number } | null>;
  /** Makes sure the reversed preview copy of an asset exists (or is being made). */
  ensureReversed: (id: number) => void;
  batch: ImportBatch | null;
  notices: Notice[];
  query: string;
  kindFilter: KindFilter;
  /** Files are being dragged over the window. */
  dragActive: boolean;

  load: () => Promise<void>;
  importPaths: (paths: string[]) => Promise<void>;
  pickAndImport: () => Promise<void>;
  remove: (ids: number[]) => Promise<void>;
  retry: (id: number) => Promise<void>;
  /** Applies a backend `asset-updated` event. */
  applyUpdate: (asset: MediaAsset) => void;
  /** Proxy encoding progress (0..1) by asset id, while encoding. */
  proxyProgress: Readonly<Record<number, number>>;
  setProxyProgress: (id: number, progress: number) => void;
  retryProxy: (id: number) => Promise<void>;
  dismissNotice: (id: number) => void;
  setQuery: (query: string) => void;
  setKindFilter: (filter: KindFilter) => void;
  setDragActive: (active: boolean) => void;
}

let noticeId = 1;
/** Ids removed in this session: late background events for them are ignored. */
const removedIds = new Set<number>();

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

function rejectionNotice(rejected: RejectedFile[]): Notice {
  return {
    id: noticeId++,
    tone: "warning",
    title: rejected.length === 1 ? "1 file was not imported" : `${rejected.length} files were not imported`,
    details: rejected.map((r) => `${fileName(r.path)}: ${r.reason}`),
  };
}

export const useMediaStore = create<MediaState>()((set, get) => {
  const addNotice = (notice: Omit<Notice, "id">) =>
    set((s) => ({ notices: [...s.notices, { ...notice, id: noticeId++ }] }));
  const fail = (title: string, err: unknown) => addNotice({ tone: "error", title, details: [errorMessage(err)] });

  return {
    assets: [],
    loaded: false,
    projectId: null,
    batch: null,
    notices: [],
    query: "",
    kindFilter: "all",
    dragActive: false,

    load: async () => {
      try {
        const assets = await listMedia();
        // Imports interrupted by closing the app are resumed by the backend.
        const processing = assets.filter((a) => a.status === "processing").length;
        set({ assets, loaded: true, batch: processing > 0 ? { total: processing, done: 0 } : null });
      } catch (err) {
        set({ loaded: true });
        fail("Could not load the media library", err);
      }
    },

    setProject: async (id) => {
      if (get().projectId === id && get().loaded) return;
      set({ projectId: id, assets: [], loaded: false, batch: null, proxyProgress: {} });
      await get().load();
    },

    relink: async (id) => {
      try {
        const asset = await relinkMedia(id);
        if (!asset) return false;
        useWaveformStore.getState().forget(id);
        set((s) => ({
          assets: s.assets.map((a) => (a.id === id ? asset : a)),
          batch: { total: (s.batch?.total ?? 0) + 1, done: s.batch?.done ?? 0 },
        }));
        return true;
      } catch (err) {
        fail("Could not relink the file", err);
        return false;
      }
    },

    relinkFolder: async () => {
      try {
        const r = await relinkFolder();
        if (!r) return null;
        const byId = new Map(r.relinked.map((a) => [a.id, a]));
        r.relinked.forEach((a) => useWaveformStore.getState().forget(a.id));
        set((s) => ({
          assets: s.assets.map((a) => byId.get(a.id) ?? a),
          batch: r.relinked.length > 0 ? { total: (s.batch?.total ?? 0) + r.relinked.length, done: s.batch?.done ?? 0 } : s.batch,
        }));
        return { relinked: r.relinked.length, notFound: r.notFound.length };
      } catch (err) {
        fail("Could not search the folder", err);
        return null;
      }
    },

    ensureReversed: (id) => {
      const a = get().assets.find((x) => x.id === id);
      if (!a || a.kind === "image" || a.reverseStatus === "pending" || a.reverseStatus === "processing") return;
      if (a.reverseStatus === "ready" && a.reversePath) return;
      // Mark it requested right away so repeated renders don't ask again.
      set((s) => ({ assets: s.assets.map((x) => (x.id === id ? { ...x, reverseStatus: "pending" } : x)) }));
      requestReverse(id)
        .then((asset) => get().applyUpdate(asset))
        .catch((err: unknown) => fail("Could not prepare reversed playback", err));
    },

    importPaths: async (paths) => {
      if (paths.length === 0) return;
      try {
        const { queued, rejected } = await importMedia(paths);
        set((s) => {
          // Assets may already have finished (fast files) before this resolves.
          const known = new Set(s.assets.map((a) => a.id));
          const fresh = queued.filter((a) => !known.has(a.id));
          const total = (s.batch?.total ?? 0) + queued.length;
          const done = (s.batch?.done ?? 0) + (queued.length - fresh.length);
          return {
            assets: [...fresh, ...s.assets],
            batch: queued.length > 0 && done < total ? { total, done } : s.batch,
            notices: rejected.length > 0 ? [...s.notices, rejectionNotice(rejected)] : s.notices,
          };
        });
      } catch (err) {
        fail("Import failed", err);
      }
    },

    pickAndImport: async () => {
      try {
        await get().importPaths(await pickMediaFiles());
      } catch (err) {
        fail("Could not open the file picker", err);
      }
    },

    remove: async (ids) => {
      try {
        await removeMedia(ids);
        const removed = new Set(ids);
        ids.forEach((id) => removedIds.add(id));
        set((s) => ({ assets: s.assets.filter((a) => !removed.has(a.id)) }));
        ids.forEach((id) => useSelectionStore.getState().clearIf("asset", id));
      } catch (err) {
        fail("Could not remove media", err);
      }
    },

    retry: async (id) => {
      try {
        const asset = await retryMedia(id);
        set((s) => ({
          assets: s.assets.map((a) => (a.id === id ? asset : a)),
          batch: { total: (s.batch?.total ?? 0) + 1, done: s.batch?.done ?? 0 },
        }));
      } catch (err) {
        fail("Could not retry", err);
      }
    },

    proxyProgress: {},
    setProxyProgress: (id, progress) => set((s) => ({ proxyProgress: { ...s.proxyProgress, [id]: progress } })),
    retryProxy: async (id) => {
      try {
        const asset = await retryProxy(id);
        get().applyUpdate(asset);
      } catch (err) {
        fail("Could not retry the preview copy", err);
      }
    },

    applyUpdate: (asset) =>
      set((s) => {
        if (removedIds.has(asset.id)) return {};
        if (s.projectId !== null && asset.projectId !== s.projectId) return {};
        const index = s.assets.findIndex((a) => a.id === asset.id);
        const wasProcessing = index === -1 || s.assets[index]?.status === "processing";
        const assets =
          index === -1 ? [asset, ...s.assets] : s.assets.map((a, i) => (i === index ? asset : a));
        let batch = s.batch;
        if (batch && wasProcessing && asset.status !== "processing") {
          const done = batch.done + 1;
          batch = done >= batch.total ? null : { ...batch, done };
        }
        let proxyProgress = s.proxyProgress;
        const encoding = asset.proxyStatus === "processing" || asset.reverseStatus === "processing";
        if (!encoding && asset.id in proxyProgress) {
          const { [asset.id]: _done, ...rest } = proxyProgress;
          proxyProgress = rest;
        }
        return { assets, batch, proxyProgress };
      }),

    dismissNotice: (id) => set((s) => ({ notices: s.notices.filter((n) => n.id !== id) })),
    setQuery: (query) => set({ query }),
    setKindFilter: (kindFilter) => set({ kindFilter }),
    setDragActive: (dragActive) => set({ dragActive }),
  };
});

/** Assets matching the current search text and type filter. */
export function filterAssets(assets: MediaAsset[], query: string, kind: KindFilter): MediaAsset[] {
  const q = query.trim().toLowerCase();
  return assets.filter(
    (a) => (kind === "all" || a.kind === kind) && (q === "" || a.fileName.toLowerCase().includes(q)),
  );
}
