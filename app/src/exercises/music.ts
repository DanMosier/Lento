/**
 * Notes, keys and MusicXML pieces shared by the exercise generators. Pure functions only (no page), so the tests
 * can run them directly. Ported from the Python generators that made the first exercises in the library.
 */

export type Step = "C" | "D" | "E" | "F" | "G" | "A" | "B";
/** A spelled note: letter, alteration (−2..2), octave (C4 = middle C), and its MIDI number. */
export interface Pitch {
  step: Step;
  alter: number;
  octave: number;
  midi: number;
}

export const LETTERS: Step[] = ["C", "D", "E", "F", "G", "A", "B"];
const PC: Record<Step, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export type Mode = "major" | "natural" | "harmonic" | "melodic";
export const MODE_NAMES: Record<Mode, string> = {
  major: "major",
  natural: "natural minor",
  harmonic: "harmonic minor",
  melodic: "melodic minor",
};

// Semitones above the tonic for each degree, going up and coming down.
export const MAJ = [0, 2, 4, 5, 7, 9, 11];
export const MEL = [0, 2, 3, 5, 7, 9, 11];
export const NAT = [0, 2, 3, 5, 7, 8, 10];
export const HAR = [0, 2, 3, 5, 7, 8, 11];
export const STEPS: Record<Mode, { up: number[]; down: number[] }> = {
  major: { up: MAJ, down: MAJ },
  natural: { up: NAT, down: NAT },
  harmonic: { up: HAR, down: HAR },
  melodic: { up: MEL, down: NAT },
};

export interface Key {
  id: string; // e.g. "f-sharp"
  name: string; // e.g. "F♯"
  step: Step;
  alter: number;
  fifths: number;
}
const key = (id: string, name: string, step: Step, alter: number, fifths: number): Key => ({ id, name, step, alter, fifths });

/** The major keys round the circle of fifths, as cellists usually spell them. */
export const MAJOR_KEYS: Key[] = [
  key("c", "C", "C", 0, 0), key("g", "G", "G", 0, 1), key("d", "D", "D", 0, 2), key("a", "A", "A", 0, 3),
  key("e", "E", "E", 0, 4), key("b", "B", "B", 0, 5), key("f-sharp", "F♯", "F", 1, 6), key("d-flat", "D♭", "D", -1, -5),
  key("a-flat", "A♭", "A", -1, -4), key("e-flat", "E♭", "E", -1, -3), key("b-flat", "B♭", "B", -1, -2), key("f", "F", "F", 0, -1),
];
/** Their relative minors (E♭ minor rather than D♯ minor). */
export const MINOR_KEYS: Key[] = [
  key("a", "A", "A", 0, 0), key("e", "E", "E", 0, 1), key("b", "B", "B", 0, 2), key("f-sharp", "F♯", "F", 1, 3),
  key("c-sharp", "C♯", "C", 1, 4), key("g-sharp", "G♯", "G", 1, 5), key("e-flat", "E♭", "E", -1, -6), key("b-flat", "B♭", "B", -1, -5),
  key("f", "F", "F", 0, -4), key("c", "C", "C", 0, -3), key("g", "G", "G", 0, -2), key("d", "D", "D", 0, -1),
];
export const keysFor = (mode: Mode): Key[] => (mode === "major" ? MAJOR_KEYS : MINOR_KEYS);

export const midi = (step: Step, alter: number, octave: number): number => 12 * (octave + 1) + PC[step] + alter;
export const dia = (step: Step, octave: number): number => 7 * octave + LETTERS.indexOf(step);
const SIGN: Record<number, string> = { [-2]: "𝄫", [-1]: "♭", 0: "", 1: "♯", 2: "𝄪" };
export const noteName = (step: Step, alter: number): string => step + SIGN[alter];

/** The note `d` scale degrees above a tonic, `semis` semitones above it, spelled on the right letter. */
export function degree(step: Step, alter: number, octave: number, d: number, semis: number): Pitch {
  const li = LETTERS.indexOf(step);
  const L = LETTERS[(li + d) % 7];
  const oc = octave + Math.floor((li + d) / 7);
  const m = midi(step, alter, octave) + semis;
  return { step: L, alter: m - midi(L, 0, oc), octave: oc, midi: m };
}

/** `count` notes of a scale from degree `start`, with a semitone pattern per degree. */
export function scaleRun(step: Step, alter: number, octave: number, count: number, steps: number[], start = 0): Pitch[] {
  const out: Pitch[] = [];
  for (let d = start; d < start + count; d++) out.push(degree(step, alter, octave, d, 12 * Math.floor(d / 7) + steps[d % 7]));
  return out;
}

/** Up, then back down without repeating the top note. `down` is the same notes ascending, spelled for descent. */
export const updown = <T>(up: T[], down: T[] = up): T[] => [...up, ...down.slice(0, -1).reverse()];

/** The lowest octave in which a note is at or above a MIDI number (36 = the cello's open C). */
export function octaveAtLeast(step: Step, alter: number, lo: number): number {
  let o = 0;
  while (midi(step, alter, o) < lo) o++;
  return o;
}

// ---- MusicXML pieces ----

/** Clefs a cellist reads, each with its bottom staff line as a diatonic step. Order matters: ties go to the first. */
export const CLEF_NAMES = ["bass", "tenor", "treble"] as const;
export type Clef = (typeof CLEF_NAMES)[number];
export const CLEFS: Record<Clef, [string, number]> = {
  bass: ["<clef><sign>F</sign><line>4</line></clef>", dia("G", 2)],
  tenor: ["<clef><sign>C</sign><line>4</line></clef>", dia("D", 3)],
  treble: ["<clef><sign>G</sign><line>2</line></clef>", dia("E", 4)],
};
export const PREF: Record<Clef, number> = { bass: 0, tenor: 0.2, treble: 1.2 }; // cellists read bass, then tenor, then treble
export const LEDGER_W = 0.6;

/** Ledger lines a note needs in a clef. */
export function ledgers(n: Pitch, c: Clef): number {
  const p = dia(n.step, n.octave) - CLEFS[c][1];
  return p > 8 ? Math.max(0, Math.floor((p - 8) / 2)) : Math.max(0, Math.floor(-p / 2));
}

/** The clef that costs least, first one winning ties (like Python's min). */
export function cheapest(score: (c: Clef) => number): Clef {
  let best: Clef = CLEF_NAMES[0];
  let bestCost = score(best);
  for (const c of CLEF_NAMES.slice(1)) {
    const v = score(c);
    if (v < bestCost) {
      best = c;
      bestCost = v;
    }
  }
  return best;
}

export const ACC: Record<number, string> = { [-2]: "flat-flat", [-1]: "flat", 0: "natural", 1: "sharp", 2: "double-sharp" };

/** Each letter's alteration in a key signature. */
export function keyAlters(fifths: number): Record<Step, number> {
  const alt = { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 } as Record<Step, number>;
  const order = "FCGDAEB";
  if (fifths > 0) for (const L of order.slice(0, fifths)) alt[L as Step] = 1;
  else for (const L of [...order].reverse().slice(0, -fifths)) alt[L as Step] = -1;
  return alt;
}

/** The whole MusicXML file around the measures. */
export function scoreXml(title: string, measures: string[]): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n' +
    `<score-partwise version="4.0"><work><work-title>${title}</work-title></work>\n` +
    '<identification><creator type="composer">Exercise</creator><encoding><software>Lento (generated)</software></encoding></identification>\n' +
    '<part-list><score-part id="P1"><part-name>Cello</part-name><score-instrument id="P1-I1"><instrument-name>Cello</instrument-name></score-instrument><midi-instrument id="P1-I1"><midi-program>43</midi-program></midi-instrument></score-part></part-list>\n' +
    '<part id="P1">' + measures.join("\n") + "</part></score-partwise>\n"
  );
}

export const pitchXml = (n: Pitch): string =>
  `<pitch><step>${n.step}</step>${n.alter ? `<alter>${n.alter}</alter>` : ""}<octave>${n.octave}</octave></pitch>`;
