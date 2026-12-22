import { describe, expect, test } from "vitest";
import { ALL, MODES, TYPES, makeExercise } from "../src/exercises/catalog";
import { PATTERNS, RANDOM } from "../src/exercises/longtones";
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

describe("scale and arpeggio together", () => {
  test("has the scale, then the arpeggio, of the one key", () => {
    const ex = makeExercise("both2", "major", "d");
    expect(ex.title).toBe("D Major Scale and Arpeggio, Two Octaves");
    expect(pitches(ex.xml)).toEqual([...pitches(makeExercise("scale2", "major", "d").xml), ...pitches(makeExercise("arpeggio2", "major", "d").xml)]);
    expect(ex.xml).toContain("D major scale</words>");
    expect(ex.xml).toContain("D major arpeggio</words>");
    expect(ex.xml.match(/<key>/g)).toHaveLength(1);
  });
  test("all twelve keys", () => {
    const ex = makeExercise("both3", "melodic", ALL);
    expect(ex.title).toBe("Circle of Fifths: Three-Octave Melodic Minor Scales and Arpeggios");
    expect(ex.xml.match(/<key>/g)).toHaveLength(12);
    expect(ex.xml.match(/<words /g)).toHaveLength(24);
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

describe("long tones", () => {
  const long = (pattern: string, seed = 0, mode: "major" | "melodic" = "major", key = "g") => makeExercise("longtones", mode, key, pattern, seed);
  const check = (xml: string) => {
    for (const bar of bars(xml)) expect(bar.total, `bar ${bar.n}`).toBe(4 * bar.div);
    expect(new DOMParser().parseFromString(xml, "application/xml").querySelector("parsererror")).toBeNull();
    const count = (re: RegExp) => (xml.match(re) ?? []).length;
    expect(count(/<tied type="start"/g)).toBe(count(/<tied type="stop"/g));
    expect(count(/<slur type="start"/g)).toBe(count(/<slur type="stop"/g));
    expect(count(/<wedge type="(crescendo|diminuendo)"/g)).toBe(count(/<wedge type="stop"/g));
  };
  for (const p of PATTERNS)
    test(`${p.id} is well formed in every key and lasts 1 to 5 minutes at 60`, () => {
      for (const m of MODES)
        for (const k of keysFor(m)) {
          const { xml } = makeExercise("longtones", m, k.id, p.id, 1234);
          check(xml);
          const seconds = bars(xml).length * 4;
          expect(seconds).toBeGreaterThanOrEqual(50);
          expect(seconds).toBeLessThanOrEqual(300);
        }
    });
  test("200 random patterns are well formed and differ from each other", () => {
    const seen = new Set<string>();
    for (let seed = 1000; seed < 1200; seed++) {
      const ex = long(RANDOM, seed);
      check(ex.xml);
      expect(ex.sections).toHaveLength(4);
      seen.add(ex.xml.replace(/<work-title>.*?<\/work-title>/, ""));
    }
    expect(seen.size).toBeGreaterThan(195);
  });
  test("a random pattern's number gives the same music again", () => {
    expect(long(RANDOM, 4821).xml).toBe(long(RANDOM, 4821).xml);
    expect(long(RANDOM, 4821).title).toBe("Long Tones 4821, G Major");
  });
  test("8-beat waves grow through a down bow and fade through an up bow, with each hairpin inside its bar", () => {
    const xml = long("waves").xml;
    const second = xml.slice(xml.indexOf("2. Waves"));
    const marks = [...second.matchAll(/<dynamics><(\w+)\/>|<wedge type="(\w+)"/g)].map((m) => m[1] ?? m[2]);
    expect(marks.slice(0, 12)).toEqual(["p", "crescendo", "stop", "mf", "crescendo", "stop", "f", "diminuendo", "stop", "mf", "diminuendo", "stop"]);
    for (const [, , body] of xml.matchAll(/<measure number="(\d+)">([\s\S]*?)<\/measure>/g))
      expect((body.match(/type="(crescendo|diminuendo)"/g) ?? []).length).toBe((body.match(/<wedge type="stop"/g) ?? []).length);
  });
  test("bows alternate, starting down", () => {
    const bows = [...long("scale").xml.matchAll(/<(up|down)-bow\/>/g)].map((m) => m[1]);
    expect(bows.slice(0, 4)).toEqual(["down", "up", "down", "up"]);
    expect(bows).toHaveLength(30);
  });
  test("melodic minor goes up raised and comes down natural", () => {
    const p = pitches(long("scale", 0, "melodic", "a").xml).slice(0, 15);
    expect(p).toEqual(["A2", "B2", "C3", "D3", "E3", "F#3", "G#3", "A3", "G3", "F3", "E3", "D3", "C3", "B2", "A2"]);
  });
  test("titles", () => {
    expect(long("waves").title).toBe("Long Tones in G Major: Crescendo and Diminuendo");
    expect(long("open").title).toBe("Long Tones: Open Strings");
  });
});
