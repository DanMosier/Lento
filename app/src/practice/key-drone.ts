/**
 * The key drone: a quiet held note under an exercise, on the key note of the bar being played. It changes with each key
 * change, so a circle of fifths exercise takes it through all twelve keys.
 */
import { store } from "../core/app";
import { Drone, INSTRUMENTS } from "../core/drone";
import { SoundBank } from "../core/sounds";
import type { Player } from "../core/player";
import type { Score } from "../core/score";
import { fromTpc } from "./view";

const SAVED = "exercises.drone"; // the Exercises screen has the same switch
export const droneOn = (): boolean => store.get<boolean>(SAVED) ?? false;
export const setDroneOn = (on: boolean): void => store.set(SAVED, on);

export interface KeyNote {
  beat: number; // where the key starts
  name: string; // "C", "F♯", "B♭"
  midi: number; // from G3 to F♯4, so C is middle C
}

/** Was this score made by Lento's exercise generators (here or on the PC)? */
export function isExercise(doc: Document): boolean {
  return Array.from(doc.getElementsByTagName("software")).some((s) => s.textContent?.includes("Lento (generated)"));
}

/** The key note of each key signature in the score's part, as shown (so a transposed score's drone moves with it). */
export function keyNotes(score: Score): KeyNote[] {
  const part = Array.from(score.doc.getElementsByTagName("part")).find((p) => p.getAttribute("id") === score.partId);
  const notes: KeyNote[] = [];
  Array.from(part?.children ?? []).filter((m) => m.localName === "measure").forEach((m, i) => {
    const key = m.getElementsByTagName("key")[0];
    if (!key) return;
    const fifths = parseInt(key.getElementsByTagName("fifths")[0]?.textContent ?? "0", 10) || 0;
    const minor = key.getElementsByTagName("mode")[0]?.textContent?.trim() === "minor";
    const place = fifths + (minor ? 3 : 0); // on the line of fifths, where C is 0
    const { step, alter } = fromTpc(place);
    const above = (((place * 7 + 5) % 12) + 12) % 12; // semitones above G3
    notes.push({ beat: score.measureStarts[i] ?? 0, name: step + (alter > 0 ? "♯" : "♭").repeat(Math.abs(alter)), midi: 55 + above });
  });
  return notes;
}

/** The key in force at a beat. */
export function keyAt(keys: KeyNote[], beat: number): KeyNote | null {
  return keys.findLast((k) => k.beat <= beat + 1e-6) ?? keys[0] ?? null;
}

const LEVEL = 0.6; // under the exercise, not over it
const EVERY = 50; // ms between looks at where playback is
const AHEAD = 0.05; // seconds early, so the change lands on the bar line

/** Follows playback by itself, so it stops however playback stopped. `shown` is told each new key, for the label. */
export class KeyDrone {
  private readonly drone: Drone;
  private timer = 0;
  private midi: number | null = null; // the note sounding

  constructor(ctx: AudioContext, out: AudioNode, private readonly shown: (key: KeyNote) => void) {
    const quiet = ctx.createGain();
    quiet.gain.value = LEVEL;
    quiet.connect(out);
    // The app's own recorded cello, whatever sound is chosen in Settings: a SoundFont or MIDI output is shared with
    // playback, and changing the drone's note there would cut off the exercise's notes too.
    this.drone = new Drone(ctx, new SoundBank(ctx), () => quiet, "recorded");
  }

  /** Call when playback has started, at `beat`. `on` is asked all along, so the drone can be switched while it plays. */
  follow(keys: KeyNote[], beat: number, player: Pick<Player, "playing" | "currentBeat">, on: () => boolean): void {
    this.stop();
    const look = () => {
      if (!player.playing) return this.stop();
      beat = player.currentBeat(-AHEAD) ?? beat; // during the count-in, the key it starts in
      const key = on() ? keyAt(keys, beat) : null;
      if (!key) return this.silence();
      if (key.midi === this.midi) return;
      this.midi = key.midi;
      this.shown(key);
      // playback is always at A = 440, so the drone is too
      void this.drone.start(INSTRUMENTS.find((i) => i.id === "cello")!, key.midi, 440);
    };
    this.timer = window.setInterval(look, EVERY);
    look();
  }

  stop(): void {
    window.clearInterval(this.timer);
    this.silence();
  }

  private silence(): void {
    if (this.midi !== null) this.drone.stop();
    this.midi = null;
  }
}
