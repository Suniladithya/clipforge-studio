/**
 * Reusable pool of <video>/<audio> elements.
 *
 * Elements are never created per clip and torn down at cuts. Each frame the
 * engine says which clips need an element (`bindAll`), and the pool hands out
 * one by preference:
 *   1. the element that served this clip last frame (no reload, no seek);
 *   2. an idle element already holding the same file, closest in time (a
 *      split clip continues on the same decoder without a seek);
 *   3. an empty element, a new one (up to `cap`), or the least recently used
 *      idle one (which then loads the new file).
 * Idle elements keep their file loaded so returning to a clip is instant;
 * beyond `cap` the least recently used ones are emptied to free decoders.
 */
export type PoolKind = "video" | "audio";

export interface Slot {
  readonly el: HTMLMediaElement;
  url: string | null;
  clipId: string | null;
  claimed: boolean;
  lastUsed: number;
  /** Last seek target set while paused (avoids re-seeking to the same spot). */
  target: number | null;
  /** Set when play() was called: the media time it started from, until it is seen advancing. */
  starting: number | null;
  failed: boolean;
}

export interface BindRequest {
  clipId: string;
  url: string;
  /** Desired media time in seconds (used to pick the closest idle element). */
  time: number;
  /** Optional requests (preloading) never evict or grow the pool past `cap`. */
  required: boolean;
}

/** Binds (about one per rendered frame) an empty element may sit unused before it is removed (~5 s). */
const IDLE_BINDS = 300;

export class MediaPool {
  private slots: Slot[] = [];
  private clock = 0;

  constructor(
    private readonly kind: PoolKind,
    private readonly cap: number,
    private readonly host: HTMLElement,
    private readonly onChange: () => void,
    /** Called before an element is thrown away (e.g. to unhook it from the audio graph). */
    private readonly onRemove: (el: HTMLMediaElement) => void = () => undefined,
  ) {}

  get size(): number {
    return this.slots.length;
  }

  /** Elements currently holding a file (for diagnostics/tests). */
  loadedCount(): number {
    return this.slots.filter((s) => s.url !== null).length;
  }

  slotFor(clipId: string): Slot | undefined {
    return this.slots.find((s) => s.claimed && s.clipId === clipId);
  }

  private create(): Slot {
    const el = document.createElement(this.kind);
    el.crossOrigin = "anonymous"; // the asset protocol sends CORS headers; keeps the canvas readable
    el.preload = "auto";
    el.muted = true;
    if (el instanceof HTMLVideoElement) {
      el.playsInline = true;
      el.disablePictureInPicture = true;
    }
    const slot: Slot = { el, url: null, clipId: null, claimed: false, lastUsed: 0, target: null, starting: null, failed: false };
    el.addEventListener("seeked", this.onChange);
    el.addEventListener("loadeddata", this.onChange);
    el.addEventListener("error", () => {
      slot.failed = true;
      this.onChange();
    });
    this.host.appendChild(el);
    this.slots.push(slot);
    return slot;
  }

  private load(slot: Slot, url: string): void {
    if (slot.url === url) return;
    slot.url = url;
    slot.target = null;
    slot.starting = null;
    slot.failed = false;
    slot.el.src = url;
  }

  private empty(slot: Slot): void {
    slot.el.pause();
    slot.el.removeAttribute("src");
    slot.el.load(); // releases the decoder
    slot.url = null;
    slot.clipId = null;
    slot.target = null;
  }

  /** Assigns elements for this frame. Unrequested elements become idle (paused). */
  bindAll(requests: readonly BindRequest[]): Map<string, Slot> {
    this.clock++;
    for (const s of this.slots) s.claimed = false;
    const out = new Map<string, Slot>();
    const claim = (slot: Slot, r: BindRequest) => {
      this.load(slot, r.url);
      slot.clipId = r.clipId;
      slot.claimed = true;
      slot.lastUsed = this.clock;
      out.set(r.clipId, slot);
    };

    // Pass 1: keep existing assignments.
    const rest: BindRequest[] = [];
    for (const r of requests) {
      const own = this.slots.find((s) => !s.claimed && s.clipId === r.clipId && s.url === r.url);
      if (own) claim(own, r);
      else rest.push(r);
    }
    // Pass 2: required first, then optional (preloads).
    rest.sort((a, b) => Number(b.required) - Number(a.required));
    for (const r of rest) {
      let best: Slot | undefined;
      for (const s of this.slots) {
        if (s.claimed || s.url !== r.url) continue;
        if (!best || Math.abs(s.el.currentTime - r.time) < Math.abs(best.el.currentTime - r.time)) best = s;
      }
      best ??= this.slots.find((s) => !s.claimed && s.url === null);
      if (!best && (this.slots.length < this.cap || r.required)) best = this.create();
      if (!best) {
        const idle = this.slots.filter((s) => !s.claimed).sort((a, b) => a.lastUsed - b.lastUsed)[0];
        if (idle && r.required) best = idle;
        else if (idle && !r.required && this.slots.length >= this.cap) continue; // don't evict for a preload
      }
      if (best) claim(best, r);
    }

    for (const s of this.slots) {
      if (!s.claimed) {
        if (!s.el.paused) s.el.pause();
        s.starting = null;
        s.clipId = null;
      }
    }
    // Over capacity (a burst of required clips): empty the least recently used idle ones.
    const idle = this.slots.filter((s) => !s.claimed && s.url !== null).sort((a, b) => a.lastUsed - b.lastUsed);
    while (this.loadedCount() > this.cap && idle.length > 0) this.empty(idle.shift()!);
    // ...and drop extra empty elements that have not been used for a while, so a
    // burst doesn't leave the pool larger for good (recently used ones are kept:
    // recreating them at every cut would make playback stutter).
    for (let i = this.slots.length - 1; i >= 0 && this.slots.length > this.cap; i--) {
      const s = this.slots[i]!;
      if (!s.claimed && s.url === null && this.clock - s.lastUsed > IDLE_BINDS) {
        this.onRemove(s.el);
        s.el.remove();
        this.slots.splice(i, 1);
      }
    }
    return out;
  }

  pauseAll(): void {
    for (const s of this.slots) if (!s.el.paused) s.el.pause();
  }

  destroy(): void {
    for (const s of this.slots) {
      this.empty(s);
      this.onRemove(s.el);
      s.el.remove();
    }
    this.slots = [];
  }
}

/** Decoded still images (WebP proxies), least-recently-used, capped. */
export class ImageCache {
  private images = new Map<string, HTMLImageElement>();

  constructor(
    private readonly cap: number,
    private readonly onChange: () => void,
  ) {}

  get(url: string): HTMLImageElement | null {
    let img = this.images.get(url);
    if (img) {
      this.images.delete(url); // refresh LRU position
      this.images.set(url, img);
    } else {
      img = new Image();
      img.crossOrigin = "anonymous";
      img.decoding = "async";
      img.onload = this.onChange;
      img.src = url;
      this.images.set(url, img);
      while (this.images.size > this.cap) {
        const oldest = this.images.keys().next().value as string;
        this.images.delete(oldest);
      }
    }
    return img.complete && img.naturalWidth > 0 ? img : null;
  }

  clear(): void {
    this.images.clear();
  }
}
