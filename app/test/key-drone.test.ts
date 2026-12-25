import { describe, expect, it } from "vitest";
import { ALL, MODES, makeExercise, TYPES } from "../src/exercises/catalog";
import { keysFor } from "../src/exercises/music";
import { parseScore } from "../src/core/score";
import { isExercise, keyAt, keyNotes } from "../src/practice/key-drone";
import { applyView } from "../src/practice/view";

describe("key drone", () => {
  it("is the exercise's key note in every key, near middle C", () => {
    for (const mode of MODES)
      for (const k of keysFor(mode)) {
        const s = parseScore(makeExercise("scale2", mode, k.id).xml);
        expect(isExercise(s.doc)).toBe(true);
        const keys = keyNotes(s);
        expect(keys.map((x) => x.name), `${k.name} ${mode}`).toEqual([k.name]);
        expect((keys[0].midi - s.notes[0].midi) % 12).toBe(0); // the scale starts on it
        expect(keys[0].midi).toBeGreaterThanOrEqual(55);
        expect(keys[0].midi).toBeLessThanOrEqual(66);
      }
    expect(keyNotes(parseScore(makeExercise("scale2", "major", "c").xml))[0].midi).toBe(60); // C4
  });
  it("changes with every key round the circle of fifths", () => {
    for (const t of TYPES.filter((x) => x.allKeys))
      for (const mode of MODES) {
        const s = parseScore(makeExercise(t.id, mode, ALL).xml);
        const keys = keyNotes(s);
        expect(keys.map((k) => k.name)).toEqual(keysFor(mode).map((k) => k.name));
        for (const k of keys) {
          expect((k.midi - s.notes.find((n) => n.beat === k.beat)!.midi) % 12).toBe(0); // each key's first note
          expect(keyAt(keys, k.beat)).toBe(k);
        }
        expect(keyAt(keys, keys[1].beat - 0.01)).toBe(keys[0]);
      }
  });
  it("follows a Galamian day into its other key and back", () => {
    expect(keyNotes(parseScore(makeExercise("galamian", "melodic", "a").xml)).map((k) => k.name)).toEqual(["A", "C", "A"]);
  });
  it("moves with a transposed score", () => {
    const s = parseScore(makeExercise("scale2", "major", "c").xml);
    applyView(s.doc, { transpose: 2, clef: "written" }, [s.partId], s.partId);
    expect(keyNotes(s)[0]).toMatchObject({ name: "D", midi: 62 });
  });
});
