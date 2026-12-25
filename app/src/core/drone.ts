/**
 * The drone: one steady note to play against, from any symphonic instrument. It uses the same sounds as playback:
 * your own SoundFont or MIDI output when Settings has one chosen, otherwise the app's recorded instruments.
 */
import type { SoundBank } from "./sounds";
import { soundQuality } from "./sounds";
import { midiSupported, soundFontInfo } from "./user-sounds";

export interface DroneInstrument {
  id: string;
  label: string;
  group: "Strings" | "Woodwinds" | "Brass" | "Percussion and keyboards";
  program: number; // General MIDI, 1-based
  lo: number; // lowest and highest note offered (MIDI numbers)
  hi: number;
  recorded: boolean; // comes with the app; the others need a SoundFont or MIDI output
  decays?: boolean; // plucked and struck notes die away, so they are struck again and again
}

export const INSTRUMENTS: DroneInstrument[] = [
  { id: "violin", label: "Violin", group: "Strings", program: 41, lo: 55, hi: 96, recorded: true },
  { id: "viola", label: "Viola", group: "Strings", program: 42, lo: 48, hi: 86, recorded: true },
  { id: "cello", label: "Cello", group: "Strings", program: 43, lo: 36, hi: 77, recorded: true },
  { id: "contrabass", label: "Double bass", group: "Strings", program: 44, lo: 24, hi: 60, recorded: true },
  { id: "harp", label: "Harp", group: "Strings", program: 47, lo: 28, hi: 101, recorded: true, decays: true },
  { id: "piccolo", label: "Piccolo", group: "Woodwinds", program: 73, lo: 74, hi: 108, recorded: false },
  { id: "flute", label: "Flute", group: "Woodwinds", program: 74, lo: 60, hi: 96, recorded: true },
  { id: "oboe", label: "Oboe", group: "Woodwinds", program: 69, lo: 58, hi: 89, recorded: true },
  { id: "english-horn", label: "English horn", group: "Woodwinds", program: 70, lo: 52, hi: 81, recorded: false },
  { id: "clarinet", label: "Clarinet", group: "Woodwinds", program: 72, lo: 50, hi: 90, recorded: true },
  { id: "bassoon", label: "Bassoon", group: "Woodwinds", program: 71, lo: 34, hi: 75, recorded: true },
  { id: "horn", label: "French horn", group: "Brass", program: 61, lo: 33, hi: 77, recorded: true },
  { id: "trumpet", label: "Trumpet", group: "Brass", program: 57, lo: 52, hi: 84, recorded: true },
  { id: "trombone", label: "Trombone", group: "Brass", program: 58, lo: 34, hi: 65, recorded: true },
  { id: "tuba", label: "Tuba", group: "Brass", program: 59, lo: 29, hi: 62, recorded: true },
  { id: "timpani", label: "Timpani", group: "Percussion and keyboards", program: 48, lo: 36, hi: 60, recorded: true, decays: true },
  { id: "piano", label: "Piano", group: "Percussion and keyboards", program: 1, lo: 21, hi: 108, recorded: true, decays: true },
  { id: "celesta", label: "Celesta", group: "Percussion and keyboards", program: 9, lo: 60, hi: 108, recorded: false, decays: true },
  { id: "glockenspiel", label: "Glockenspiel", group: "Percussion and keyboards", program: 10, lo: 79, hi: 108, recorded: false, decays: true },
  { id: "xylophone", label: "Xylophone", group: "Percussion and keyboards", program: 14, lo: 65, hi: 108, recorded: false, decays: true },
  { id: "marimba", label: "Marimba", group: "Percussion and keyboards", program: 13, lo: 45, hi: 96, recorded: false, decays: true },
  { id: "vibraphone", label: "Vibraphone", group: "Percussion and keyboards", program: 12, lo: 53, hi: 89, recorded: false, decays: true },
  { id: "tubular-bells", label: "Tubular bells", group: "Percussion and keyboards", program: 15, lo: 60, hi: 77, recorded: false, decays: true },
];

/** Where the drone's sound comes from: your own SoundFont, the MIDI output, or the app's recordings. */
export function droneSource(): "soundfont" | "midi" | "recorded" {
  const q = soundQuality();
  if (q === "soundfont" && soundFontInfo()) return q;
  if (q === "midi" && midiSupported()) return q;
  return "recorded";
}

/** The instruments that can really sound: all of them from a SoundFont or MIDI output, else the recorded ones. */
export function available(source = droneSource()): DroneInstrument[] {
  return source === "recorded" ? INSTRUMENTS.filter((i) => i.recorded) : INSTRUMENTS;
}

/** MIDI number of a note (0 = C … 11 = B) in a piano octave: middle C is C4, the A above it A4. */
export const midiOf = (note: number, octave: number): number => 12 * (octave + 1) + note;

export const OCTAVES = [0, 1, 2, 3, 4, 5, 6, 7, 8];

/** The octaves in which this instrument has this note. */
export function octavesFor(i: DroneInstrument, note: number): number[] {
  return OCTAVES.filter((o) => midiOf(note, o) >= i.lo && midiOf(note, o) <= i.hi);
}

/** The octave to use when the one asked for is out of the instrument's range: the nearest it has. */
export function nearestOctave(i: DroneInstrument, note: number, octave: number): number {
  return octavesFor(i, note).reduce((a, b) => (Math.abs(b - octave) < Math.abs(a - octave) ? b : a));
}

/**
 * How many cents a steady recording is away from `hz`, averaged over any vibrato. Players drift up to 15 cents or so,
 * which passes in a melody but not in a note you tune against. Each harmonic is turned down to zero frequency and
 * summed over one period at a time; how fast the sums still turn is how far off it is.
 */
export function centsOff(x: Float32Array, rate: number, hz: number): number {
  const period = rate / hz;
  const blocks = Math.floor(x.length / period);
  let total = 0;
  let weight = 0;
  for (let h = 1; h <= 6 && h * hz < rate * 0.4; h++) {
    const step = (2 * Math.PI * h) / period;
    let pr = 0;
    let pi = 0;
    let sr = 0;
    let si = 0;
    for (let b = 0; b < blocks; b++) {
      let re = 0;
      let im = 0;
      for (let i = Math.floor(b * period), end = Math.floor((b + 1) * period); i < end; i++) {
        re += x[i] * Math.cos(step * i);
        im -= x[i] * Math.sin(step * i);
      }
      sr += re * pr + im * pi;
      si += im * pr - re * pi;
      pr = re;
      pi = im;
    }
    const w = Math.hypot(sr, si);
    total += w * 1200 * Math.log2(1 + Math.atan2(si, sr) / (2 * Math.PI * h));
    weight += w;
  }
  return weight ? total / weight : 0;
}

const AGAIN = 2.6; // seconds between strikes of a note that dies away
const FADE = 0.08;

export class Drone {
  private timer = 0;
  private asked = 0; // counts requests, so a sound that finishes loading after a newer one (or a stop) is dropped
  private bus: GainNode | null = null;
  private nodes = new Set<AudioScheduledSourceNode>();
  private outside = false;

  constructor(
    private readonly ctx: AudioContext,
    private readonly sounds: SoundBank,
    private readonly out: () => AudioNode,
    private readonly only?: "recorded", // always the app's recordings, whatever Settings says
  ) {}

  /**
   * Plays a note until `stop()`, replacing the one playing once the new sound has loaded. Call it from a tap.
   * Resolves to what is heard ("synth": the sound couldn't be loaded), or null if something newer took over.
   */
  async start(i: DroneInstrument, midi: number, a4: number): Promise<"outside" | "recorded" | "synth" | null> {
    const mine = ++this.asked;
    if (this.ctx.state !== "running") void this.ctx.resume();
    const source = this.only ?? droneSource();
    await this.sounds.want([i.id], source === "recorded" ? "light" : source);
    if (mine === this.asked && !this.sounds.ready(i.id) && source !== "recorded") await this.sounds.want([i.id], "light");
    if (mine !== this.asked) return null;
    this.silence();
    const cents = 1200 * Math.log2(a4 / 440);
    const out = this.out();
    if (this.sounds.hold("drone", i.program, midi, 0.7, cents, out)) {
      this.outside = true;
      if (i.decays) this.timer = window.setInterval(() => this.sounds.hold("drone", i.program, midi, 0.7, cents, out), AGAIN * 1000);
      return "outside";
    }
    const bus = this.ctx.createGain();
    bus.gain.setValueAtTime(0, this.ctx.currentTime);
    bus.gain.linearRampToValueAtTime(1, this.ctx.currentTime + (i.decays ? 0.005 : FADE));
    bus.connect(out);
    this.bus = bus;
    if (!this.sounds.ready(i.id)) {
      this.tone(midi, a4, bus);
      return "synth";
    }
    const strike = () =>
      this.sounds.play(i.id, midi, this.ctx.currentTime, i.decays ? AGAIN : 1e6, 0.7, bus, (n) => {
        this.track(n);
        this.tune(n as AudioBufferSourceNode, midi, cents);
      });
    strike();
    if (i.decays) this.timer = window.setInterval(strike, AGAIN * 1000);
    return "recorded";
  }

  stop(): void {
    this.asked++;
    this.silence();
  }

  private silence(): void {
    window.clearInterval(this.timer);
    if (this.outside) this.sounds.stopOutside();
    this.outside = false;
    const bus = this.bus;
    if (!bus) return;
    this.bus = null;
    const now = this.ctx.currentTime;
    bus.gain.setTargetAtTime(0, now, FADE / 3);
    for (const n of this.nodes) n.stop(now + FADE * 2);
    this.nodes.clear();
    window.setTimeout(() => bus.disconnect(), 500);
  }

  private track(n: AudioScheduledSourceNode): void {
    this.nodes.add(n);
    n.onended = () => this.nodes.delete(n);
  }

  /** Moves a recording to the tuner's A, and corrects a held one for how far off its player was. */
  private tune(n: AudioBufferSourceNode, midi: number, cents: number): void {
    let off = 0;
    if (n.loop && n.buffer) {
      const { sampleRate } = n.buffer;
      const held = n.buffer.getChannelData(0).subarray(Math.round(n.loopStart * sampleRate), Math.round(n.loopEnd * sampleRate));
      off = centsOff(held, sampleRate, (440 * 2 ** ((midi - 69) / 12)) / n.playbackRate.value);
    }
    n.detune.value = cents - off;
  }

  /** A plain steady tone, for when a sound can't be loaded (offline before its first use). */
  private tone(midi: number, a4: number, out: AudioNode): void {
    const osc = this.ctx.createOscillator();
    const real = new Float32Array([0, 1, 0.5, 0.33, 0.25, 0.2]);
    osc.setPeriodicWave(this.ctx.createPeriodicWave(real, new Float32Array(real.length)));
    osc.frequency.value = a4 * 2 ** ((midi - 69) / 12);
    const gain = this.ctx.createGain();
    gain.gain.value = 0.15;
    osc.connect(gain).connect(out);
    osc.start();
    this.track(osc);
  }
}
