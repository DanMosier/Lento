/** A live tuner: microphone in, nearest note and cents out. */
import { detectPitch, reading, type Reading } from "../core/live-pitch";

export { detectPitch, reading, type Reading };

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
    this.analyser.fftSize = 4096;
    src.connect(this.analyser);
    const buf = new Float32Array(this.analyser.fftSize);
    this.timer = window.setInterval(() => {
      this.analyser!.getFloatTimeDomainData(buf);
      const hz = detectPitch(buf, this.ctx.sampleRate);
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
