/** A live tuner: microphone in, nearest note and cents out. */
import { detectPitch, reading, type Reading } from "../core/live-pitch";

export { detectPitch, reading, type Reading };

const SIZE = 8192;

/**
 * The pitch of any instrument, from a piano's lowest A (27.5 Hz) to its highest C (4186 Hz). `x` is the last SIZE
 * samples. Most notes are found in the newest half of them. Lower ones need all of it, at a quarter of the detail,
 * which keeps the work small enough for a phone.
 */
export function detectAnyPitch(x: Float32Array, rate: number): number | null {
  const recent = x.subarray(x.length >> 1);
  const hz = detectPitch(recent, rate, 55, 4400);
  if (hz) return hz > 700 ? refine(recent, rate, hz) : hz;
  const low = new Float32Array(x.length >> 2);
  for (let i = 0; i < low.length; i++) low[i] = (x[4 * i] + x[4 * i + 1] + x[4 * i + 2] + x[4 * i + 3]) / 4;
  return detectPitch(low, rate / 4, 26, 60);
}

/** A high note's period is only a few samples, too few to measure in cents, so this measures many periods at once. */
function refine(x: Float32Array, rate: number, hz: number): number {
  let period = rate / hz;
  for (const count of [4, 16]) {
    const differ = (lag: number) => {
      let s = 0;
      for (let i = 0; i + lag < x.length && i < 2048; i++) s += (x[i] - x[i + lag]) ** 2;
      return s;
    };
    const near = Math.round(count * period);
    let best = near;
    for (let lag = near - 2; lag <= near + 2; lag++) if (differ(lag) < differ(best)) best = lag;
    const [a, b, c] = [differ(best - 1), differ(best), differ(best + 1)];
    const den = a - 2 * b + c;
    period = (best + (den > 0 ? Math.max(-1, Math.min(1, (0.5 * (a - c)) / den)) : 0)) / count;
  }
  return rate / period;
}

export class Tuner {
  onReading: ((r: Reading | null) => void) | null = null;
  private stream: MediaStream | null = null;
  private analyser: AnalyserNode | null = null;
  private timer = 0;
  private recent: number[] = [];

  constructor(private readonly ctx: AudioContext, public a4 = 440) {}

  get running(): boolean {
    return this.stream !== null;
  }

  async start(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("this browser cannot use the microphone (it needs https)");
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    if (this.ctx.state !== "running") await this.ctx.resume();
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = SIZE;
    src.connect(this.analyser);
    const buf = new Float32Array(this.analyser.fftSize);
    this.timer = window.setInterval(() => {
      this.analyser!.getFloatTimeDomainData(buf);
      const hz = detectAnyPitch(buf, this.ctx.sampleRate);
      if (hz === null) {
        this.recent = [];
        this.onReading?.(null);
        return;
      }
      // median of the last few readings steadies the needle without lagging much
      this.recent.push(hz);
      if (this.recent.length > 5) this.recent.shift();
      const sorted = [...this.recent].sort((p, q) => p - q);
      this.onReading?.(reading(sorted[sorted.length >> 1], this.a4));
    }, 60);
  }

  stop(): void {
    window.clearInterval(this.timer);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.analyser = null;
  }
}
