import { describe, expect, test } from "vitest";
import { ALL, MODES, TYPES, makeExercise } from "../src/exercises/catalog";
import { keysFor } from "../src/exercises/music";

/** Bars as [measure number, sum of note durations (not chord tones), divisions]. */
function bars(xml: string): { n: string; total: number; div: number }[] {
  const div = +(xml.match(/<divisions>(\d+)<\/divisions>/)?.[1] ?? 0);
  return [...xml.matchAll(/<measure number="(\d+)">([\s\S]*?)<\/measure>/g)].map(([, n, body]) => ({
    n, div,
    total: [...body.matchAll(/<note>([\s\S]*?)<\/note>/g)].filter(([, b]) => !b.includes("<chord/>"))
      .reduce((s, [, b]) => s + +(b.match(/<duration>(\d+)<\/duration>/)?.[1] ?? 0), 0),
  }));
}
const pitches = (xml: string) =>
  [...xml.matchAll(/<pitch><step>(\w)<\/step>(?:<alter>(-?\d)<\/alter>)?<octave>(\d)<\/octave><\/pitch>/g)]
    .map(([, s, a, o]) => `${s}${a === "1" ? "#" : a === "-1" ? "b" : a === "2" ? "x" : a === "-2" ? "bb" : ""}${o}`);

describe("every exercise in every key", () => {
  for (const t of TYPES)
    for (const m of MODES)
      for (const k of [...keysFor(m).map((x) => x.id), ...(t.allKeys ? [ALL] : [])])
        test(`${t.id} ${m} ${k}`, () => {
          const ex = makeExercise(t.id, m, k);
          const b = bars(ex.xml);
          expect(b.length).toBeGreaterThan(1);
          for (const bar of b) expect(bar.total, `bar ${bar.n}`).toBe(4 * bar.div);
          expect(ex.fileName).toMatch(/^exercises_[a-z0-9-]+\.musicxml$/);
          expect(new DOMParser().parseFromString(ex.xml, "application/xml").querySelector("parsererror")).toBeNull();
        });
});

describe("spelling", () => {
  test("A harmonic minor raises the 7th both ways", () => {
    const p = pitches(makeExercise("scale2", "harmonic", "a").xml);
    expect(p.slice(0, 8)).toEqual(["A2", "B2", "C3", "D3", "E3", "F3", "G#3", "A3"]);
    expect(p.filter((x) => x.startsWith("G")).every((x) => x.startsWith("G#"))).toBe(true);
  });
  test("A natural minor has no sharps", () => {
    expect(pitches(makeExercise("scale2", "natural", "a").xml).some((x) => x.includes("#"))).toBe(false);
  });
  test("A melodic minor goes up with F# G# and down with F G", () => {
    const p = pitches(makeExercise("scale2", "melodic", "a").xml);
    expect(p.slice(5, 7)).toEqual(["F#3", "G#3"]);
    const down = p.slice(15);
    expect(down.slice(-7, -5)).toEqual(["G3", "F3"]);
  });
  test("G-sharp harmonic minor needs F double sharp", () => {
    const xml = makeExercise("scale2", "harmonic", "g-sharp").xml;
    expect(pitches(xml)).toContain("Fx3");
    expect(xml).toContain("<accidental>double-sharp</accidental>");
  });
  test("a single key starts on its lowest tonic and comes back to it", () => {
    const p = pitches(makeExercise("scale3", "major", "d").xml);
    expect(p[0]).toBe("D2");
    expect(p[p.length - 1]).toBe("D2");
    expect(p).toContain("D5");
  });
  test("titles", () => {
    expect(makeExercise("scale2", "harmonic", "c-sharp").title).toBe("C♯ Harmonic Minor Scale, Two Octaves");
    expect(makeExercise("arpeggio3", "natural", ALL).title).toBe("Circle of Fifths: Three-Octave Minor Arpeggios");
    expect(makeExercise("galamian", "melodic", "e-flat").title).toBe("Galamian-Style Day in E♭ Melodic Minor");
    expect(makeExercise("galamian", "major", "c").fileName).toBe("exercises_galamian-style-day-in-c-major.musicxml");
  });
});

describe("Galamian day", () => {
  test("a minor day turns to its relative major in part 3", () => {
    const xml = makeExercise("galamian", "harmonic", "e-flat").xml;
    expect(xml).toContain("Part 3 · G♭ major. 10. Major scale, 3 octaves");
    expect(xml).toContain("Part 2 · Arpeggios. 9. Minor triad (E♭–G♭–B♭)");
    expect(xml).toContain("<fifths>-6</fifths><mode>minor</mode>");
    expect(xml).toContain("<fifths>-6</fifths><mode>major</mode>") ; // the same signature, now major
  });
  test("a major day turns to its parallel minor", () => {
    expect(makeExercise("galamian", "major", "d-flat").xml).toContain("Part 3 · C♯ minor. 10. Melodic minor scale, 3 octaves");
  });
  test("has the scale fingerings", () => {
    expect((makeExercise("galamian", "natural", "a").xml.match(/<fingering>/g) ?? []).length).toBeGreaterThan(150);
  });
  test("can't be made for all keys at once", () => {
    expect(() => makeExercise("galamian", "major", ALL)).toThrow();
  });
});
