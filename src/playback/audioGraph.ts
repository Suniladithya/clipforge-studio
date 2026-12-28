/**
 * Routes pooled media elements through Web Audio so clip volume can go above
 * 100% (up to 200%) and fades are smooth: element → GainNode → master →
 * analyser → speakers. Each element is connected once, the first time it
 * plays sound (createMediaElementSource can only be called once per element).
 */
export class AudioGraph {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private readonly gains = new WeakMap<HTMLMediaElement, GainNode>();
  private buf: Float32Array<ArrayBuffer> | null = null;

  private context(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: "playback" });
      this.master = this.ctx.createGain();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.master.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  /** Called from the play gesture so the context may start. */
  resume(): void {
    const ctx = this.context();
    if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
  }

  /** Sets an element's gain (linear, 0..2), ramping briefly to avoid clicks. */
  setGain(el: HTMLMediaElement, gain: number): void {
    const ctx = this.context();
    let node = this.gains.get(el);
    if (!node) {
      node = ctx.createGain();
      ctx.createMediaElementSource(el).connect(node);
      node.connect(this.master as GainNode);
      this.gains.set(el, node);
    }
    const g = Math.max(0, Math.min(2, gain));
    if (Math.abs(node.gain.value - g) < 1e-4) return;
    node.gain.setTargetAtTime(g, ctx.currentTime, 0.015);
  }

  /** RMS level of the mixed output (0..~1), for meters and tests. */
  level(): number {
    if (!this.analyser) return 0;
    this.buf ??= new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (const v of this.buf) sum += v * v;
    return Math.sqrt(sum / this.buf.length);
  }

  close(): void {
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
  }
}
