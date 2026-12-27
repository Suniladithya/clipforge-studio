/**
 * Master playback clock in timeline ticks. Driven by a monotonic wall clock
 * (performance.now in the app, injectable for tests); media elements are
 * slaved to it, not the other way round, so any number of tracks share one
 * timebase.
 *
 * `hold()` freezes time while media is still loading (a stall) so pictures
 * and sound don't fall behind; time resumes from where it stopped.
 */
import { TICKS_PER_SECOND } from "@/timeline/time";

export class PlaybackClock {
  private originTicks = 0;
  private originMs = 0;
  private running = false;
  private speed = 1;
  private heldSince: number | null = null;

  constructor(private readonly nowMs: () => number = () => performance.now()) {}

  get isRunning(): boolean {
    return this.running;
  }

  get rate(): number {
    return this.speed;
  }

  /** Current time in (fractional) ticks. */
  time(): number {
    if (!this.running) return this.originTicks;
    const now = this.heldSince ?? this.nowMs();
    return this.originTicks + ((now - this.originMs) * TICKS_PER_SECOND * this.speed) / 1000;
  }

  start(atTicks: number): void {
    this.originTicks = atTicks;
    this.originMs = this.nowMs();
    this.heldSince = null;
    this.running = true;
  }

  stop(): number {
    const t = this.time();
    this.running = false;
    this.heldSince = null;
    this.originTicks = t;
    return t;
  }

  /** Jumps to a time; keeps running if it was. */
  seek(ticks: number): void {
    this.originTicks = ticks;
    this.originMs = this.nowMs();
    if (this.heldSince !== null) this.heldSince = this.originMs;
  }

  setSpeed(speed: number): void {
    const t = this.time();
    this.speed = speed;
    this.seek(t);
  }

  /** Freeze (stall) or unfreeze. Unfreezing continues from the frozen time. */
  hold(on: boolean): void {
    if (!this.running) return;
    if (on && this.heldSince === null) {
      this.heldSince = this.nowMs();
    } else if (!on && this.heldSince !== null) {
      const frozen = this.time();
      this.heldSince = null;
      this.seek(frozen);
    }
  }

  get held(): boolean {
    return this.heldSince !== null;
  }
}
