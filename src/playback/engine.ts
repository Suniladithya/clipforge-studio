/**
 * Preview playback engine.
 *
 * One master clock (ticks) drives everything. Each animation frame:
 *   1. read the time from the clock (or the playhead when paused);
 *   2. ask the compositor which clips are visible/audible at that time;
 *   3. bind pooled <video>/<audio> elements to those clips (reused, never
 *      recreated per frame) and preload the clips starting next;
 *   4. keep each element in sync with the clock (seek when far off, small
 *      playbackRate nudges when slightly off), holding the clock while a
 *      needed element is still loading;
 *   5. draw the layers bottom-to-top onto one canvas;
 *   6. write the playhead back to the timeline (a frame boundary).
 *
 * It only ever plays the proxies made by the backend; final export (a later
 * phase) is a separate FFmpeg pipeline that reads the original files.
 */
import { proxyUrl } from "@/lib/tauri/commands";
import { useMediaStore } from "@/store/mediaStore";
import { PREVIEW_RESOLUTIONS, usePlaybackStore } from "@/store/playbackStore";
import { useProjectStore } from "@/store/projectStore";
import { selectedClipIds, useSelectionStore } from "@/store/selectionStore";
import { useTimelineStore } from "@/store/timelineStore";
import type { MediaClip, Project, TextClip } from "@/timeline/model";
import { floorToFrame, ticksPerFrame, TICKS_PER_SECOND } from "@/timeline/time";
import type { MediaAsset } from "@/types/media";
import { resolutionFor } from "@/types/project";
import { PlaybackClock } from "./clock";
import { containRect, frameAt, mediaTimeAt, playbackRange, upcomingMediaClips, type Solo } from "./compositor";
import { ImageCache, MediaPool, type BindRequest, type Slot } from "./mediaPool";

/** Pool sizes: enough for a few overlapping tracks plus the next clips. */
const VIDEO_ELEMENTS = 6;
const AUDIO_ELEMENTS = 6;
const IMAGES = 24;
/** Clips starting within this window are loaded and seeked ahead of time. */
const PRELOAD_TICKS = 1.5 * TICKS_PER_SECOND;
/** Playing: seek if an element is further off than this (seconds)... */
const HARD_SYNC = 0.15;
/** ...otherwise nudge its rate when it is off by more than this. */
const SOFT_SYNC = 0.02;
/** A stalled element holds the clock at most this long (ms), then is skipped. */
const MAX_HOLD_MS = 4000;
/** Starting elements hold the clock at most this long (ms). */
const MAX_START_MS = 600;
/** Paused: draw anyway if a seek has not finished after this long (ms). */
const MAX_SEEK_WAIT_MS = 1500;

export interface EngineStats {
  playing: boolean;
  videoElements: number;
  videoLoaded: number;
  audioElements: number;
  audioLoaded: number;
  framesDrawn: number;
  lastDrawMs: number;
  held: boolean;
  canvas: { width: number; height: number };
}

type LayerState = "ok" | "preparing" | "unavailable" | "offline";

export class PlaybackEngine {
  private readonly clock = new PlaybackClock();
  private readonly host: HTMLDivElement;
  private readonly videos: MediaPool;
  private readonly audios: MediaPool;
  private readonly images: ImageCache;
  private readonly unsubscribe: (() => void)[] = [];
  private ctx: CanvasRenderingContext2D | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private raf = 0;
  private renderQueued = false;
  private lastWrittenPlayhead = -1;
  private holdStarted: number | null = null;
  private holdReason: "loading" | "starting" | null = null;
  private seekWaitStarted: number | null = null;
  private framesDrawn = 0;
  private lastDrawMs = 0;
  private rangeEnd = 0;
  private assets = new Map<number, MediaAsset>();

  constructor() {
    this.host = document.createElement("div");
    this.host.setAttribute("aria-hidden", "true");
    // In the viewport (so the browser keeps decoding) but invisible.
    Object.assign(this.host.style, {
      position: "fixed",
      left: "0",
      top: "0",
      width: "1px",
      height: "1px",
      overflow: "hidden",
      opacity: "0",
      pointerEvents: "none",
      zIndex: "-1",
    });
    document.body.appendChild(this.host);
    const changed = () => this.requestRender();
    this.videos = new MediaPool("video", VIDEO_ELEMENTS, this.host, changed);
    this.audios = new MediaPool("audio", AUDIO_ELEMENTS, this.host, changed);
    this.images = new ImageCache(IMAGES, changed);
    this.indexAssets();

    this.unsubscribe.push(
      useProjectStore.subscribe(changed),
      useMediaStore.subscribe((s, prev) => {
        if (s.assets !== prev.assets || s.proxyProgress !== prev.proxyProgress) {
          this.indexAssets();
          changed();
        }
      }),
      useSelectionStore.subscribe(() => {
        if (usePlaybackStore.getState().scope === "selection") changed();
      }),
      useTimelineStore.subscribe((s, prev) => {
        if (s.playhead !== prev.playhead && s.playhead !== this.lastWrittenPlayhead) this.onExternalSeek(s.playhead);
        if (s.draft !== prev.draft || s.playhead !== prev.playhead) changed();
      }),
      usePlaybackStore.subscribe((s, prev) => {
        if (s.playing !== prev.playing) {
          if (s.playing) this.start();
          else this.stop();
        }
        if (s.speed !== prev.speed) this.clock.setSpeed(s.speed);
        if (s.scope !== prev.scope && s.playing) s.setPlaying(false);
        changed();
      }),
    );
  }

  attach(canvas: HTMLCanvasElement): void {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: false });
    this.requestRender();
  }

  detach(canvas: HTMLCanvasElement): void {
    if (this.canvas === canvas) {
      this.canvas = null;
      this.ctx = null;
    }
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.unsubscribe.forEach((u) => u());
    this.videos.destroy();
    this.audios.destroy();
    this.images.clear();
    this.host.remove();
  }

  stats(): EngineStats {
    return {
      playing: this.clock.isRunning,
      videoElements: this.videos.size,
      videoLoaded: this.videos.loadedCount(),
      audioElements: this.audios.size,
      audioLoaded: this.audios.loadedCount(),
      framesDrawn: this.framesDrawn,
      lastDrawMs: this.lastDrawMs,
      held: this.clock.held,
      canvas: { width: this.canvas?.width ?? 0, height: this.canvas?.height ?? 0 },
    };
  }

  // ---- state -----------------------------------------------------------------

  private indexAssets(): void {
    this.assets = new Map(useMediaStore.getState().assets.map((a) => [a.id, a]));
  }

  private project(): Project {
    return useTimelineStore.getState().draft?.project ?? useProjectStore.getState().project;
  }

  private solo(): Solo {
    if (usePlaybackStore.getState().scope !== "selection") return null;
    return new Set(selectedClipIds(useSelectionStore.getState().selection));
  }

  private start(): void {
    const project = this.project();
    const range = playbackRange(project, this.solo());
    if (range.end <= range.start) {
      usePlaybackStore.getState().setPlaying(false);
      return;
    }
    let t = useTimelineStore.getState().playhead;
    // At (or past) the end, or outside the solo range: start from the beginning.
    if (t < range.start || t >= range.end - ticksPerFrame(project.settings.frameRate)) t = range.start;
    this.rangeEnd = range.end;
    this.clock.setSpeed(usePlaybackStore.getState().speed);
    this.clock.start(t);
    this.holdStarted = null;
    this.holdReason = null;
    this.writePlayhead(t);
    this.requestRender();
  }

  private stop(): void {
    if (!this.clock.isRunning) return;
    const t = this.clock.stop();
    this.videos.pauseAll();
    this.audios.pauseAll();
    this.writePlayhead(t);
    this.requestRender();
  }

  private onExternalSeek(ticks: number): void {
    if (this.clock.isRunning) {
      this.clock.seek(ticks);
    }
  }

  private writePlayhead(ticks: number): void {
    const fps = this.project().settings.frameRate;
    const frame = Math.max(0, floorToFrame(Math.round(ticks), fps));
    if (frame === useTimelineStore.getState().playhead) return;
    this.lastWrittenPlayhead = frame;
    useTimelineStore.setState({ playhead: frame });
  }

  // ---- loop ------------------------------------------------------------------

  requestRender(): void {
    if (this.renderQueued) return;
    this.renderQueued = true;
    this.raf = requestAnimationFrame(this.tick);
  }

  private readonly tick = (): void => {
    this.renderQueued = false;
    const started = performance.now();
    const playing = this.clock.isRunning;
    let t = playing ? this.clock.time() : useTimelineStore.getState().playhead;

    if (playing && t >= this.rangeEnd) {
      t = this.rangeEnd;
      this.clock.stop();
      // Leave the playhead on the last frame, not past the end.
      const fps = this.project().settings.frameRate;
      this.writePlayhead(Math.max(0, this.rangeEnd - ticksPerFrame(fps)));
      this.videos.pauseAll();
      this.audios.pauseAll();
      usePlaybackStore.getState().setPlaying(false);
      return;
    }

    this.renderAt(t, playing);
    if (playing) {
      this.writePlayhead(this.clock.time());
      this.requestRender();
    }
    this.lastDrawMs = performance.now() - started;
  };

  private urlFor(clip: MediaClip): { url: string | null; state: LayerState } {
    const asset = this.assets.get(clip.assetId);
    if (!asset || asset.missing) return { url: null, state: "offline" };
    if (asset.proxyStatus === "ready" && asset.proxyPath) return { url: proxyUrl(asset.proxyPath), state: "ok" };
    if (asset.proxyStatus === "error" || asset.status === "error") return { url: null, state: "unavailable" };
    return { url: null, state: "preparing" };
  }

  private renderAt(t: number, playing: boolean): void {
    const project = this.project();
    const solo = this.solo();
    const spec = frameAt(project, t, solo);
    const fps = project.settings.frameRate;
    // Paused: show the source frame under the middle of the timeline frame.
    const offset = playing ? 0 : ticksPerFrame(fps) / 2 / TICKS_PER_SECOND;

    // 1. Bind elements: every active video clip (picture and/or sound), audio clips, and preloads.
    const videoReq: BindRequest[] = [];
    const audioReq: BindRequest[] = [];
    for (const src of spec.audio) {
      const { url } = this.urlFor(src.clip);
      if (!url) continue;
      const r = { clipId: src.clip.id, url, time: src.mediaTime + offset, required: true };
      (src.clip.kind === "video" ? videoReq : audioReq).push(r);
    }
    for (const clip of upcomingMediaClips(project, t, PRELOAD_TICKS, solo)) {
      const { url } = this.urlFor(clip);
      if (!url) continue;
      const r = { clipId: clip.id, url, time: clip.sourceIn / TICKS_PER_SECOND, required: false };
      (clip.kind === "video" ? videoReq : audioReq).push(r);
    }
    const vSlots = this.videos.bindAll(videoReq);
    const aSlots = this.audios.bindAll(audioReq);

    // 2. Sync.
    const speed = usePlaybackStore.getState().speed;
    const active: { slot: Slot; clip: MediaClip; mediaTime: number; muted: boolean }[] = [];
    for (const src of spec.audio) {
      const slot = (src.clip.kind === "video" ? vSlots : aSlots).get(src.clip.id);
      if (slot && !slot.failed) active.push({ slot, clip: src.clip, mediaTime: src.mediaTime, muted: src.muted });
    }
    if (playing) this.syncAllPlaying(active, speed);
    else for (const a of active) this.syncPaused(a.slot, a.mediaTime + offset);

    // Preloads: park at their first frame, paused and silent.
    const activeIds = new Set(spec.audio.map((s) => s.clip.id));
    for (const [id, slot] of [...vSlots, ...aSlots]) {
      if (activeIds.has(id) || slot.failed) continue;
      const req = videoReq.find((r) => r.clipId === id) ?? audioReq.find((r) => r.clipId === id);
      if (req) this.syncPaused(slot, req.time + ticksPerFrame(fps) / 2 / TICKS_PER_SECOND);
    }

    // 3. Paused: wait for pending seeks so the picture is exact (no half-updated composites).
    if (!playing) {
      const pending = spec.layers.some((l) => {
        if (l.kind !== "video") return false;
        const s = vSlots.get(l.clip.id);
        return !!s && !s.failed && (s.el.seeking || s.el.readyState < HTMLMediaElement.HAVE_CURRENT_DATA);
      });
      if (pending) {
        this.seekWaitStarted ??= performance.now();
        if (performance.now() - this.seekWaitStarted < MAX_SEEK_WAIT_MS) {
          // 'seeked'/'loadeddata' re-render; this is the fallback.
          setTimeout(() => this.requestRender(), 100);
          return;
        }
      }
      this.seekWaitStarted = null;
    }

    this.draw(project, spec.layers, vSlots);
  }

  /**
   * Keeps the playing elements on the master clock.
   *
   * - Loading/seeking element (a stall): the clock holds and every element
   *   pauses where the clock stopped, so none runs ahead.
   * - Starting element (play() called but not advancing yet, ~100-200 ms on
   *   a laptop): the clock holds while all start, then re-anchors to the
   *   slowest one. Without this the clock races ahead of a starting decoder
   *   and the resulting seeks restart decoding again and again.
   * - Otherwise: seek when far off, nudge the rate when slightly off.
   */
  private syncAllPlaying(active: { slot: Slot; clip: MediaClip; mediaTime: number; muted: boolean }[], speed: number): void {
    const now = performance.now();
    for (const { slot } of active) {
      if (slot.starting !== null && !slot.el.paused && Math.abs(slot.el.currentTime - slot.starting) > 0.004) slot.starting = null;
    }
    const loading = active.some(({ slot }) => !canPlayNow(slot.el));
    const starting = !loading && active.some(({ slot }) => slot.starting !== null || slot.el.paused);
    const reason = loading ? "loading" : starting ? "starting" : null;
    if (reason !== this.holdReason) this.holdStarted = reason ? now : null;
    const wasStarting = this.holdReason === "starting";
    this.holdReason = reason;
    const limit = reason === "loading" ? MAX_HOLD_MS : MAX_START_MS;
    const holding = reason !== null && this.holdStarted !== null && now - this.holdStarted < limit;

    if (holding && reason === "loading") {
      this.clock.hold(true);
      for (const a of active) this.parkWhileHeld(a.slot, a.mediaTime);
      return;
    }
    if (holding && reason === "starting") {
      this.clock.hold(true);
      for (const { slot, muted } of active) {
        slot.target = null;
        slot.el.muted = muted;
        slot.el.playbackRate = speed;
        if (slot.el.paused) {
          slot.starting = slot.el.currentTime;
          void slot.el.play().catch(() => undefined);
        }
      }
      return;
    }

    if (this.clock.held) {
      const frozen = this.clock.time();
      this.clock.hold(false);
      if (wasStarting && reason === null && active.length > 0) {
        // Re-anchor to the slowest element: t = start + (currentTime*600 - sourceIn).
        const anchor = Math.min(
          ...active.map(({ slot, clip }) => clip.start + slot.el.currentTime * TICKS_PER_SECOND - clip.sourceIn),
        );
        if (Math.abs(anchor - frozen) < HARD_SYNC * TICKS_PER_SECOND) this.clock.seek(anchor);
      }
    }
    const t = this.clock.time();
    for (const { slot, clip, muted } of active) {
      this.syncPlaying(slot, mediaTimeAt(clip, t), speed, muted);
    }
  }

  private syncPlaying(slot: Slot, mediaTime: number, speed: number, muted: boolean): void {
    const el = slot.el;
    slot.target = null;
    el.muted = muted;
    if (el.seeking) return;
    const drift = el.currentTime - mediaTime;
    if (Math.abs(drift) > HARD_SYNC) {
      el.currentTime = mediaTime;
      el.playbackRate = speed;
    } else if (Math.abs(drift) > SOFT_SYNC) {
      // Catch up / slow down by up to 10% (inaudible), proportional to the error.
      el.playbackRate = speed * (1 - Math.max(-0.1, Math.min(0.1, drift)));
    } else if (el.playbackRate !== speed) {
      el.playbackRate = speed;
    }
    if (el.paused) {
      slot.starting = el.currentTime;
      void el.play().catch(() => undefined);
    }
  }

  /** While the clock is held: everything waits, positioned where the clock stopped. */
  private parkWhileHeld(slot: Slot, mediaTime: number): void {
    const el = slot.el;
    slot.target = null;
    slot.starting = null;
    if (!el.paused) el.pause();
    if (!el.seeking && el.readyState >= HTMLMediaElement.HAVE_METADATA && Math.abs(el.currentTime - mediaTime) > HARD_SYNC) {
      el.currentTime = mediaTime;
    }
  }

  private syncPaused(slot: Slot, mediaTime: number): void {
    const el = slot.el;
    slot.starting = null;
    if (!el.paused) el.pause();
    el.muted = true;
    // Before metadata the element can't seek; its 'loadeddata' event re-renders.
    if (el.readyState < HTMLMediaElement.HAVE_METADATA) return;
    const target = Number.isFinite(el.duration) ? Math.min(mediaTime, Math.max(0, el.duration - 0.001)) : mediaTime;
    if (slot.target !== null && Math.abs(slot.target - target) < 0.0005) return; // already there / on its way
    slot.target = target;
    if (Math.abs(el.currentTime - target) > 0.0005) el.currentTime = target;
  }

  // ---- drawing ---------------------------------------------------------------

  private draw(project: Project, layers: ReturnType<typeof frameAt>["layers"], vSlots: Map<string, Slot>): void {
    const canvas = this.canvas;
    const ctx = this.ctx;
    if (!canvas || !ctx) return;
    const out = resolutionFor(project.settings.aspectRatio);
    const factor = PREVIEW_RESOLUTIONS[usePlaybackStore.getState().resolution];
    const W = Math.round(out.width * factor);
    const H = Math.round(out.height * factor);
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
    }
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);
    ctx.imageSmoothingQuality = factor < 1 ? "low" : "medium";

    for (const layer of layers) {
      if (layer.kind === "text") {
        drawText(ctx, layer.clip, W, H);
        continue;
      }
      const { url, state } = this.urlFor(layer.clip);
      const asset = this.assets.get(layer.clip.assetId);
      if (layer.kind === "video") {
        const slot = vSlots.get(layer.clip.id);
        const el = slot?.el as HTMLVideoElement | undefined;
        if (url && el && !slot?.failed && el.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && el.videoWidth > 0) {
          const r = containRect(el.videoWidth, el.videoHeight, W, H);
          ctx.drawImage(el, r.x, r.y, r.w, r.h);
        } else if (!url || slot?.failed) {
          this.drawPlaceholder(ctx, slot?.failed ? "unavailable" : state, asset, W, H);
        }
      } else {
        const img = url ? this.images.get(url) : null;
        if (img) {
          const r = containRect(img.naturalWidth, img.naturalHeight, W, H);
          ctx.drawImage(img, r.x, r.y, r.w, r.h);
        } else if (!url) {
          this.drawPlaceholder(ctx, state, asset, W, H);
        }
      }
    }
    this.framesDrawn++;
  }

  private drawPlaceholder(ctx: CanvasRenderingContext2D, state: LayerState, asset: MediaAsset | undefined, W: number, H: number): void {
    const r = containRect(asset?.width ?? W, asset?.height ?? H, W, H);
    ctx.fillStyle = "#16181d";
    ctx.fillRect(r.x, r.y, r.w, r.h);
    const progress = asset ? useMediaStore.getState().proxyProgress[asset.id] : undefined;
    const label =
      state === "offline"
        ? "Media offline"
        : state === "unavailable"
          ? "Preview unavailable"
          : `Preparing preview${progress !== undefined ? ` ${Math.round(progress * 100)}%` : "…"}`;
    ctx.fillStyle = state === "preparing" ? "#9aa0ab" : "#e5a54b";
    ctx.font = `500 ${Math.max(10, Math.round(Math.min(W, H) / 24))}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, r.x + r.w / 2, r.y + r.h / 2);
  }
}

/** Text overlay: centred, multi-line, sized relative to a 1080 px short side. */
export function drawText(ctx: CanvasRenderingContext2D, clip: TextClip, W: number, H: number): void {
  const { content, fontSize, color, bold } = clip.text;
  const size = Math.max(1, fontSize * (Math.min(W, H) / 1080));
  ctx.font = `${bold ? 700 : 400} ${size}px system-ui, "Segoe UI", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const lines = content.split("\n");
  const lineHeight = size * 1.2;
  const top = H / 2 - ((lines.length - 1) * lineHeight) / 2;
  ctx.lineJoin = "round";
  ctx.lineWidth = Math.max(1, size / 12);
  ctx.strokeStyle = "rgba(0,0,0,0.6)";
  ctx.fillStyle = color;
  lines.forEach((line, i) => {
    ctx.strokeText(line, W / 2, top + i * lineHeight);
    ctx.fillText(line, W / 2, top + i * lineHeight);
  });
}

/**
 * Whether an element can show and continue its frame now. A paused element
 * needs some data ahead before starting; a playing one only a current frame
 * (a brief buffer dip doesn't stop everything).
 */
function canPlayNow(el: HTMLMediaElement): boolean {
  if (el.seeking) return false;
  return el.readyState >= (el.paused ? HTMLMediaElement.HAVE_FUTURE_DATA : HTMLMediaElement.HAVE_CURRENT_DATA);
}

// ---- singleton ---------------------------------------------------------------

let engine: PlaybackEngine | null = null;

/** The app has one preview monitor and therefore one engine. */
export function getPlaybackEngine(): PlaybackEngine {
  engine ??= new PlaybackEngine();
  return engine;
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    engine?.destroy();
    engine = null;
  });
}

