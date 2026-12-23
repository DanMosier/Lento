import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { available, centsOff, INSTRUMENTS, midiOf, nearestOctave, octavesFor } from "../src/tuner/drone";

const by = (id: string) => INSTRUMENTS.find((i) => i.id === id)!;

describe("drone notes", () => {
  it("numbers octaves as on a piano", () => {
    expect(midiOf(0, 4)).toBe(60); // middle C
    expect(midiOf(9, 4)).toBe(69); // A 440
    expect(octavesFor(by("piano"), 9)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]); // A0 is the lowest key
    expect(octavesFor(by("piano"), 0)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]); // C8 the highest
  });
  it("offers every instrument at least one octave of every note", () => {
    for (const i of INSTRUMENTS) for (let n = 0; n < 12; n++) expect(octavesFor(i, n).length, `${i.id} ${n}`).toBeGreaterThan(0);
  });
  it("moves to the nearest octave the instrument has", () => {
    expect(nearestOctave(by("cello"), 0, 1)).toBe(2);
    expect(nearestOctave(by("violin"), 0, 2)).toBe(4);
    expect(nearestOctave(by("cello"), 9, 3)).toBe(3);
  });
});

describe("drone instruments", () => {
  const packs = JSON.parse(readFileSync(join(__dirname, "../public/sounds/index.json"), "utf8")).instruments;
  it("lists every recorded instrument, over the range of its recordings", () => {
    expect(available("recorded").map((i) => i.id).sort()).toEqual(Object.keys(packs).sort());
    for (const i of available("recorded")) {
      const notes = packs[i.id].layers.f.notes as { lo: number; hi: number }[];
      expect([i.lo, i.hi], i.id).toEqual([notes[0].lo, notes[notes.length - 1].hi]);
      expect(!i.decays, i.id).toBe(packs[i.id].loop);
    }
  });
  it("adds the rest of the orchestra with a SoundFont", () => {
    expect(available("soundfont").map((i) => i.id)).toEqual(expect.arrayContaining(["piccolo", "english-horn", "celesta"]));
  });
});

describe("centsOff", () => {
  const RATE = 48000;
  const tone = (hz: number, vibratoCents = 0) => {
    let phase = 0;
    return Float32Array.from({ length: 1.5 * RATE }, (_, i) => {
      phase += (2 * Math.PI * hz * 2 ** ((vibratoCents * Math.sin((2 * Math.PI * 6 * i) / RATE)) / 1200)) / RATE;
      return 0.3 * Math.sin(phase) + 0.2 * Math.sin(2 * phase) + 0.1 * Math.sin(3 * phase);
    });
  };
  it("measures how sharp or flat a note is, through vibrato", () => {
    for (const hz of [65.41, 220, 1760])
      for (const cents of [-20, 0, 12]) {
        expect(centsOff(tone(hz * 2 ** (cents / 1200)), RATE, hz)).toBeCloseTo(cents, 0);
        expect(Math.abs(centsOff(tone(hz * 2 ** (cents / 1200), 20), RATE, hz) - cents)).toBeLessThan(2);
      }
  });
});
