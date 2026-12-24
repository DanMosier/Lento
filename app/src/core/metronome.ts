/**
 * A metronome on its own, for music Lento can't follow (a PDF). Clicks are booked a little ahead on the audio clock, so
 * they stay even while the page is busy drawing. Practice's clicks follow the score instead: see player.ts.
 */
import { clickAt } from "./click";

export const BPM_LIMITS = { min: 20, max: 300 };
export const DEFAULT_BPM = 80;

/** A whole number of beats a minute within the limits; anything that isn't a number gives `otherwise`. */
export function cleanBpm(v: unknown, otherwise = DEFAULT_BPM): number {
  const n = Math.round(Number(v));
  return n ? Math.max(BPM_LIMITS.min, Math.min(BPM_LIMITS.max, n)) : otherwise;
}

/** Works out a tempo from taps: the average gap of the last few. A pause of over 3 seconds starts again. */
export class TapTempo {
  private taps: number[] = [];

  /** Adds a tap at `ms`; returns the tempo, or null after the first tap. */
  tap(ms: number): number | null {
    const last = this.taps[this.taps.length - 1];
    if (last !== undefined && ms - last > 3000) this.taps = [];
    this.taps = [...this.taps.slice(-5), ms];
    const gaps = this.taps.length - 1;
    return gaps > 0 && ms > this.taps[0] ? cleanBpm((60_000 * gaps) / (ms - this.taps[0])) : null;
  }
}

const EVERY = 50; // ms between looks ahead
const AHEAD = 0.2; // seconds booked ahead
const AHEAD_HIDDEN = 2.5; // browsers slow a background page's timers to about one a second

export class Metronome {
  private timer = 0;
  private bus: GainNode | null = null;
  private next = 0; // audio time of the next click
  private beat = 0; // which beat of the bar it is
  private flashes = new Set<number>();
  private bpm = DEFAULT_BPM;
  private beats = 4;

  /** `onBeat` is called as each click is heard. */
  constructor(private readonly ctx: AudioContext, private readonly onBeat: (first: boolean) => void = () => undefined) {}

  get running(): boolean {
    return !!this.bus;
  }

  /** Tempo and beats in a bar (1: no accent). While it runs, they take effect from the next beat or so. */
  set(bpm: number, beats: number): void {
    this.bpm = bpm;
    if (beats !== this.beats) this.beat = 0;
    this.beats = beats;
  }

  /** Starts on the first beat. Call it from a tap. */
  start(): void {
    this.stop();
    if (this.ctx.state !== "running") void this.ctx.resume();
    this.bus = this.ctx.createGain();
    this.bus.connect(this.ctx.destination);
    this.beat = 0;
    this.next = this.ctx.currentTime + 0.06;
    this.book();
    this.timer = window.setInterval(() => this.book(), EVERY);
  }

  stop(): void {
    window.clearInterval(this.timer);
    for (const f of this.flashes) window.clearTimeout(f);
    this.flashes.clear();
    this.bus?.disconnect(); // silences the clicks already booked
    this.bus = null;
  }

  private book(): void {
    if (!this.bus) return;
    const now = this.ctx.currentTime;
    const until = now + (document.hidden ? AHEAD_HIDDEN : AHEAD);
    while (this.next < until) {
      // after a long freeze, the beats that were missed are skipped, not played in a burst
      if (this.next >= now - 0.02) {
        const first = this.beat === 0 && this.beats > 1;
        clickAt(this.ctx, this.bus, Math.max(now, this.next), first ? 2 : 1);
        const f = window.setTimeout(() => {
          this.flashes.delete(f);
          this.onBeat(first);
        }, (this.next - now) * 1000);
        this.flashes.add(f);
      }
      this.next += 60 / this.bpm;
      this.beat = (this.beat + 1) % this.beats;
    }
  }
}
