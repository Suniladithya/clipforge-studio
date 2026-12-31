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
 *   5. evaluate the frame (keyframes, effects, transitions, text animation;
 *      src/render/evaluate.ts) and draw it with the WebGL2 compositor;
 *   6. write the playhead back to the timeline (a frame boundary).
 *
 * It only ever plays the proxies made by the backend; final export (a later
 * phase) is a separate FFmpeg pipeline that reads the original files.
 *
 * Reversed clips play the asset's *reversed proxy* forwards (element time =
 * reverseSpan − source time). Until the backend has made it, they are shown
 * by seeking the normal proxy frame by frame, without sound ("scrubbing").
 */
import { proxyUrl } from "@/lib/tauri/commands";
import { useMediaStore } from "@/store/mediaStore";
import { PREVIEW_RESOLUTIONS, usePlaybackStore } from "@/store/playbackStore";
import { useProjectStore } from "@/store/projectStore";
import { selectedClipIds, useSelectionStore } from "@/store/selectionStore";
import { useTimelineStore } from "@/store/timelineStore";
import { evaluateFrame } from "@/render/evaluate";
import { type FramePlan, type LayerPlan, sourceFrameMiddle } from "@/render/plan";
import { drawPlaceholder, OFFLINE_LABEL } from "@/render/placeholder";
import { measureText, rasterizeText } from "@/render/text";
import { GlRenderer, type LayerSource } from "@/render/webgl";
import type { MediaClip, Project } from "@/timeline/model";
import { speedAt } from "@/timeline/speed";
import { floorToFrame, ticksPerFrame, TICKS_PER_SECOND } from "@/timeline/time";
import type { MediaAsset } from "@/types/media";
import { resolutionFor } from "@/types/project";
import { PlaybackClock } from "./clock";
import { AudioGraph } from "./audioGraph";
import { mediaTimeAt, playbackRange, upcomingMediaClips, type Solo } from "./compositor";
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
  renderer: "webgl2" | "unavailable";
  /** RMS of the mixed audio output. */
  audioLevel: number;
  /** Layers of the last drawn frame whose media was still loading. */
  pendingLayers: number;
}

interface Active {
  slot: Slot;
  clip: MediaClip;
  /** Seconds in the bound element (not the source, for reversed proxies). */
  mediaTime: number;
  gain: number;
  /** Clip speed at this instant (multiplies the global playback speed). */
  rate: number;
}

type LayerState = "ok" | "preparing" | "unavailable" | "offline";

export class PlaybackEngine {
  private readonly clock = new PlaybackClock();
  private readonly host: HTMLDivElement;
  private readonly videos: MediaPool;
  private readonly audios: MediaPool;
  private readonly images: ImageCache;
  private readonly unsubscribe: (() => void)[] = [];
  private renderer: GlRenderer | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private readonly audio = new AudioGraph();
  private readonly textCache = new Map<string, HTMLCanvasElement>();
  private readonly placeholderCache = new Map<string, HTMLCanvasElement>();
  private raf = 0;
  private renderQueued = false;
  private lastWrittenPlayhead = -1;
  private holdStarted: number | null = null;
  private holdReason: "loading" | "starting" | null = null;
  private seekWaitStarted: number | null = null;
  private framesDrawn = 0;
  private pendingLayers = 0;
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
    const release = (el: HTMLMediaElement) => this.audio.release(el);
    this.videos = new MediaPool("video", VIDEO_ELEMENTS, this.host, changed, release);
    this.audios = new MediaPool("audio", AUDIO_ELEMENTS, this.host, changed, release);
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
    this.createRenderer();
    canvas.addEventListener("webglcontextlost", this.onContextLost);
    canvas.addEventListener("webglcontextrestored", this.onContextRestored);
    this.requestRender();
  }

  detach(canvas: HTMLCanvasElement): void {
    if (this.canvas === canvas) {
      canvas.removeEventListener("webglcontextlost", this.onContextLost);
      canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
      this.renderer?.destroy();
      this.renderer = null;
      this.canvas = null;
    }
  }

  private createRenderer(): void {
    if (!this.canvas) return;
    try {
      this.renderer = new GlRenderer(this.canvas);
    } catch (e) {
      console.error("Preview renderer unavailable:", e);
      this.renderer = null;
    }
  }

  private readonly onContextLost = (e: Event): void => {
    e.preventDefault();
    this.renderer = null;
  };

  private readonly onContextRestored = (): void => {
    this.createRenderer();
    this.requestRender();
  };

  /** Rendered RGBA at canvas pixels (dev/test diagnostics). */
  samplePixels(points: [number, number][]): [number, number, number, number][] {
    return this.renderer?.readPixels(points) ?? [];
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.unsubscribe.forEach((u) => u());
    this.videos.destroy();
    this.audios.destroy();
    this.images.clear();
    this.renderer?.destroy();
    this.audio.close();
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
      renderer: this.renderer ? "webgl2" : "unavailable",
      audioLevel: this.audio.level(),
      pendingLayers: this.pendingLayers,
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
    this.audio.resume();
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

  /** The reversed proxy of a reversed clip, when it is ready. */
  private reversedCopy(clip: MediaClip): { path: string; span: number } | null {
    if (!clip.reversed) return null;
    const a = this.assets.get(clip.assetId);
    return a && a.reverseStatus === "ready" && a.reversePath && a.reverseSpan !== null
      ? { path: a.reversePath, span: a.reverseSpan }
      : null;
  }

  /** A reversed clip without its reversed proxy yet: shown by seeking, muted. */
  private scrubbing(clip: MediaClip): boolean {
    return clip.reversed && this.reversedCopy(clip) === null;
  }

  /** Source seconds → seconds in the element bound to the clip. */
  private elementTime(clip: MediaClip, sourceSeconds: number): number {
    const rev = this.reversedCopy(clip);
    return rev ? rev.span - sourceSeconds : sourceSeconds;
  }

  private urlFor(clip: MediaClip): { url: string | null; state: LayerState } {
    const asset = this.assets.get(clip.assetId);
    if (!asset || asset.missing) return { url: null, state: "offline" };
    if (clip.reversed && asset.proxyStatus === "ready") {
      const rev = this.reversedCopy(clip);
      if (rev) return { url: proxyUrl(rev.path), state: "ok" };
      useMediaStore.getState().ensureReversed(asset.id);
    }
    if (asset.proxyStatus === "ready" && asset.proxyPath) return { url: proxyUrl(asset.proxyPath), state: "ok" };
    if (asset.proxyStatus === "error" || asset.status === "error") return { url: null, state: "unavailable" };
    return { url: null, state: "preparing" };
  }

  /** Output size of the preview canvas. */
  private outputSize(project: Project): { W: number; H: number } {
    const out = resolutionFor(project.settings.aspectRatio);
    const factor = PREVIEW_RESOLUTIONS[usePlaybackStore.getState().resolution];
    return { W: Math.round(out.width * factor), H: Math.round(out.height * factor) };
  }

  private evaluate(project: Project, t: number, solo: Solo): FramePlan {
    const { W, H } = this.outputSize(project);
    return evaluateFrame(project, t, {
      width: W,
      height: H,
      solo,
      assetSize: (id) => {
        const a = this.assets.get(id);
        return a?.width && a.height ? { width: a.width, height: a.height } : null;
      },
      textSize: measureText,
    });
  }

  private renderAt(t: number, playing: boolean): void {
    const project = this.project();
    const solo = this.solo();
    const plan = this.evaluate(project, t, solo);
    const fps = project.settings.frameRate;
    // Paused: show the source frame under the middle of the timeline frame.
    const offset = playing ? 0 : ticksPerFrame(fps) / 2 / TICKS_PER_SECOND;

    // 1. What needs an element: video pictures (incl. a transition's outgoing clip) and sound.
    const needs = new Map<string, { clip: MediaClip; time: number; gain: number }>();
    for (const l of plan.layers) {
      if (l.source.kind !== "video") continue;
      const clip = project.clips[l.clipId];
      if (clip && clip.kind === "video") needs.set(clip.id, { clip, time: l.source.time, gain: 0 });
    }
    for (const a of plan.audio) {
      const clip = project.clips[a.clipId];
      if (!clip || (clip.kind !== "video" && clip.kind !== "audio")) continue;
      const n = needs.get(clip.id);
      if (n) n.gain = a.gain;
      else needs.set(clip.id, { clip, time: a.time, gain: a.gain });
    }
    const videoReq: BindRequest[] = [];
    const audioReq: BindRequest[] = [];
    // Paused: the source frame under the middle of the timeline frame (half a frame back for reversed clips).
    const shown = (clip: MediaClip, time: number) => this.elementTime(clip, time + (clip.reversed ? -offset : offset));
    for (const { clip, time } of needs.values()) {
      const { url } = this.urlFor(clip);
      if (!url) continue;
      (clip.kind === "video" ? videoReq : audioReq).push({ clipId: clip.id, url, time: shown(clip, time), required: true });
    }
    for (const clip of upcomingMediaClips(project, t, PRELOAD_TICKS, solo)) {
      if (needs.has(clip.id)) continue;
      const { url } = this.urlFor(clip);
      if (!url) continue;
      const r = { clipId: clip.id, url, time: this.elementTime(clip, clip.sourceIn / TICKS_PER_SECOND), required: false };
      (clip.kind === "video" ? videoReq : audioReq).push(r);
    }
    const vSlots = this.videos.bindAll(videoReq);
    const aSlots = this.audios.bindAll(audioReq);

    // 2. Sync.
    const speed = usePlaybackStore.getState().speed;
    const active: Active[] = [];
    for (const { clip, time, gain } of needs.values()) {
      const slot = (clip.kind === "video" ? vSlots : aSlots).get(clip.id);
      if (!slot || slot.failed) continue;
      if (playing && this.scrubbing(clip)) {
        // No reversed proxy yet: follow the clock by seeking (it never holds the clock).
        this.syncPaused(slot, sourceFrameMiddle(time, this.assets.get(clip.assetId)?.frameRate));
        continue;
      }
      active.push({ slot, clip, mediaTime: this.elementTime(clip, time), gain, rate: speedAt(clip, t - clip.start) });
    }
    if (playing) this.syncAllPlaying(active, speed);
    else {
      for (const a of active) {
        this.syncPaused(a.slot, sourceFrameMiddle(shown(a.clip, needs.get(a.clip.id)?.time ?? 0), this.assets.get(a.clip.assetId)?.frameRate));
      }
    }

    // Preloads: park at their first frame, paused and silent.
    for (const [id, slot] of [...vSlots, ...aSlots]) {
      if (needs.has(id) || slot.failed) continue;
      const req = videoReq.find((r) => r.clipId === id) ?? audioReq.find((r) => r.clipId === id);
      if (req) this.syncPaused(slot, req.time + ticksPerFrame(fps) / 2 / TICKS_PER_SECOND);
    }

    // 3. Paused: wait for pending seeks so the picture is exact (no half-updated composites).
    if (!playing) {
      const pending = plan.layers.some((l) => {
        if (l.source.kind !== "video") return false;
        const s = vSlots.get(l.clipId);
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

    this.draw(project, plan, vSlots);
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
  private syncAllPlaying(active: Active[], speed: number): void {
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
      for (const { slot, gain, rate } of active) {
        slot.target = null;
        this.applyGain(slot.el, gain);
        slot.el.playbackRate = speed * rate;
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
        // Re-anchor to the slowest element: t ≈ start + ±(source time*600 - sourceIn) / clip speed.
        const anchor = Math.min(
          ...active.map(({ slot, clip, rate }) => {
            const rev = this.reversedCopy(clip);
            const source = rev ? rev.span - slot.el.currentTime : slot.el.currentTime;
            return clip.start + ((clip.reversed ? -1 : 1) * (source * TICKS_PER_SECOND - clip.sourceIn)) / rate;
          }),
        );
        if (Math.abs(anchor - frozen) < HARD_SYNC * TICKS_PER_SECOND) this.clock.seek(anchor);
      }
    }
    const t = this.clock.time();
    for (const { slot, clip, gain } of active) {
      this.syncPlaying(slot, this.elementTime(clip, mediaTimeAt(clip, t)), speed * speedAt(clip, t - clip.start), gain);
    }
  }

  /** Muted elements stay muted (no decode-to-graph cost); audible ones go through their gain node. */
  private applyGain(el: HTMLMediaElement, gain: number): void {
    if (gain <= 0) {
      el.muted = true;
      return;
    }
    try {
      this.audio.setGain(el, gain);
    } catch (e) {
      console.warn("Audio routing failed; playing at element volume", e);
    }
    el.muted = false;
  }

  private syncPlaying(slot: Slot, mediaTime: number, speed: number, gain: number): void {
    const el = slot.el;
    slot.target = null;
    this.applyGain(el, gain);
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

  private draw(project: Project, plan: FramePlan, vSlots: Map<string, Slot>): void {
    const renderer = this.renderer;
    if (!renderer) return;
    const unit = Math.min(plan.width, plan.height) / 1080;
    let pending = 0;
    renderer.render(plan, (l) => {
      const src = this.sourceFor(project, l, vSlots, unit);
      if (!src) pending++;
      return src;
    });
    this.pendingLayers = pending;
    this.framesDrawn++;
  }

  private sourceFor(project: Project, l: LayerPlan, vSlots: Map<string, Slot>, unit: number): LayerSource | null {
    const src = l.source;
    if (src.kind === "text") {
      const key = `text:${unit.toFixed(4)}:${src.visibleChars}:${JSON.stringify(src.style)}`;
      let canvas = this.textCache.get(key);
      if (!canvas) {
        canvas = document.createElement("canvas");
        rasterizeText(canvas, src.style, src.visibleChars, unit);
        this.textCache.set(key, canvas);
        if (this.textCache.size > 24) this.textCache.delete(this.textCache.keys().next().value as string);
      }
      return { dynamic: false, key, el: canvas, width: canvas.width, height: canvas.height };
    }
    const clip = project.clips[l.clipId];
    if (!clip || (clip.kind !== "video" && clip.kind !== "image")) return null;
    const { url, state } = this.urlFor(clip);
    if (src.kind === "video") {
      const slot = vSlots.get(clip.id);
      const el = slot?.el as HTMLVideoElement | undefined;
      if (url && el && !slot?.failed && el.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && el.videoWidth > 0) {
        return { dynamic: true, el, width: el.videoWidth, height: el.videoHeight };
      }
      if (!url || slot?.failed) return this.placeholder(slot?.failed ? "unavailable" : state, clip.assetId);
      return null;
    }
    const img = url ? this.images.get(url) : null;
    if (img) return { dynamic: false, key: url as string, el: img, width: img.naturalWidth, height: img.naturalHeight };
    return url ? null : this.placeholder(state, clip.assetId);
  }

  /** "Preparing / offline / unavailable" card at the asset's aspect ratio. */
  private placeholder(state: LayerState, assetId: number): LayerSource {
    const asset = this.assets.get(assetId);
    const progress = useMediaStore.getState().proxyProgress[assetId];
    const label =
      state === "offline"
        ? OFFLINE_LABEL
        : state === "unavailable"
          ? "Preview unavailable"
          : `Preparing preview${progress !== undefined ? ` ${Math.round(progress * 100)}%` : "…"}`;
    const key = `ph:${assetId}:${label}`;
    let canvas = this.placeholderCache.get(key);
    if (!canvas) {
      canvas = drawPlaceholder(label, state === "preparing", asset?.width && asset.height ? asset.width / asset.height : null);
      this.placeholderCache.set(key, canvas);
      if (this.placeholderCache.size > 16) this.placeholderCache.delete(this.placeholderCache.keys().next().value as string);
    }
    return { dynamic: false, key, el: canvas, width: canvas.width, height: canvas.height };
  }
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

