/**
 * Long tones: a slow bow warmup of two to five minutes at 60 beats a minute, one key at a time. There is a bank of
 * planned patterns, and "random", which puts together four short sections from a seed (the same seed always gives the
 * same music, so a pattern can be opened and then saved). Every bow lasts whole 4/4 bars, bows alternate down and up,
 * and each section ends with a bar of rest and starts again on a down bow.
 */
import { ACC, CLEFS, MODE_NAMES, STEPS, degree, keyAlters, octaveAtLeast, pitchXml, scoreXml } from "./music";
import type { Key, Mode, Pitch } from "./music";

/** How the loudness moves within one bow. "waves" is a crescendo on one bow and a diminuendo on the next. */
type Shape = "even" | "swell" | "dip" | "waves";
interface Section {
  label: string;
  open?: boolean; // open strings: written without a key signature
  notes: Pitch[];
  bars: number | number[]; // how long each bow lasts (a list goes note by note)
  perBow?: 1 | 2 | 4; // notes slurred in each one-bar bow
  shape?: Shape;
}

export interface Pattern {
  id: string;
  name: string;
  about: string;
}
export const RANDOM = "random";
export const PATTERNS: Pattern[] = [
  { id: "full", name: "Complete warmup", about: "Open strings, a one-octave scale, swells, then bows that grow from 4 beats to 16." },
  { id: "open", name: "Open strings", about: "Each open string with 8-beat bows, then with a swell in every bow. The key makes no difference." },
  { id: "scale", name: "Slow scale", about: "One octave up and down, a 4-beat bow on each note, then again with 8-beat bows." },
  { id: "swell", name: "Swells", about: "8-beat bows on the notes of the chord: soft to loud to soft, then loud to soft to loud." },
  { id: "grow", name: "Growing bows", about: "The same two notes with bows of 4, 8, 12 and 16 beats. Save bow at the start of each one." },
  { id: "waves", name: "Crescendo and diminuendo", about: "Grow through each down bow and fade through each up bow, 4 beats and then 8." },
  { id: "thirds", name: "Slow thirds", about: "Broken thirds up and down, two notes to a 4-beat bow, for smooth left-hand changes." },
  { id: "slurs", name: "Slow slurs", about: "One slow bow for one note, then two, then four, without the bow speeding up." },
  { id: "crossings", name: "String crossings", about: "Slurs between neighbouring open strings, for a level, quiet change of string." },
  { id: RANDOM, name: "Random", about: "Open strings and three other short sections, put together at random." },
];

const OPEN = { C: degree("C", 0, 2, 0, 0), G: degree("G", 0, 2, 0, 0), D: degree("D", 0, 3, 0, 0), A: degree("A", 0, 3, 0, 0) };
const strings = (s: string): Pitch[] => [...s].map((c) => OPEN[c as keyof typeof OPEN]);

/** Notes of the key by scale degree (0 = the lowest tonic on the cello), spelled for going up or coming down. */
function inKey(k: Key, mode: Mode, degrees: number[]): Pitch[] {
  const o = octaveAtLeast(k.step, k.alter, 36);
  return degrees.map((d, i) => {
    const goingUp = i + 1 < degrees.length ? degrees[i + 1] > d : d > (degrees[i - 1] ?? d);
    const steps = goingUp ? STEPS[mode].up : STEPS[mode].down;
    return degree(k.step, k.alter, o, d, 12 * Math.floor(d / 7) + steps[d % 7]);
  });
}

const SCALE = [0, 1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3, 2, 1, 0];
const CHORD = [0, 2, 4, 7, 4, 2, 0];
const THIRDS = [0, 2, 1, 3, 2, 4, 3, 5, 4, 6, 5, 7, 7, 5, 6, 4, 5, 3, 4, 2, 3, 1, 2, 0];

function planned(id: string, deg: (d: number[]) => Pitch[]): Section[] {
  switch (id) {
    case "full":
      return [
        { label: "1. Open strings, 8 beats", open: true, notes: strings("CGDA"), bars: 2 },
        { label: "2. Scale, 4 beats", notes: deg(SCALE), bars: 1 },
        { label: "3. Swells, 8 beats", notes: deg([0, 2, 4, 7]), bars: 2, shape: "swell" },
        { label: "4. Growing bows", notes: deg([0, 4, 0, 4]), bars: [1, 2, 3, 4] },
      ];
    case "open":
      return [
        { label: "1. Open strings, 8 beats", open: true, notes: strings("CGDADGC"), bars: 2 },
        { label: "2. Swells, 8 beats", open: true, notes: strings("CGDADGC"), bars: 2, shape: "swell" },
      ];
    case "scale":
      return [
        { label: "1. Scale, 4 beats", notes: deg(SCALE), bars: 1 },
        { label: "2. Scale, 8 beats", notes: deg(SCALE), bars: 2 },
      ];
    case "swell":
      return [
        { label: "1. Soft, loud, soft", notes: deg(CHORD), bars: 2, shape: "swell" },
        { label: "2. Loud, soft, loud", notes: deg(CHORD), bars: 2, shape: "dip" },
      ];
    case "grow":
      return [{ label: "Growing bows: 4, 8, 12, 16 beats", notes: deg([0, 4, 0, 4, 0, 4, 0, 4]), bars: [1, 1, 2, 2, 3, 3, 4, 4] }];
    case "waves":
      return [
        { label: "1. Waves, 4 beats", notes: deg(SCALE.slice(0, 8)), bars: 1, shape: "waves" },
        { label: "2. Waves, 8 beats", notes: deg(SCALE.slice(7)), bars: 2, shape: "waves" },
      ];
    case "thirds":
      return [{ label: "Slow thirds, 2 notes a bow", notes: deg(THIRDS), bars: 1, perBow: 2 }];
    case "slurs":
      return [
        { label: "1. One note a bow", notes: deg(SCALE.slice(0, 8)), bars: 1 },
        { label: "2. Two notes a bow", notes: deg([...SCALE, 1]), bars: 1, perBow: 2 },
        { label: "3. Four notes a bow", notes: deg([...SCALE, 1]), bars: 1, perBow: 4 },
      ];
    case "crossings":
      return [
        { label: "1. Two notes a bow", open: true, notes: strings("CGDGDADG"), bars: 1, perBow: 2 },
        { label: "2. Four notes a bow", open: true, notes: strings("CGCGGDGDDADADGDG"), bars: 1, perBow: 4 },
        { label: "3. Rest on each string, 8 beats", open: true, notes: strings("ADGC"), bars: 2 },
      ];
  }
  throw new Error(`Unknown pattern: ${id}`);
}

/** A small repeatable random source (mulberry32): the same seed gives the same numbers on every device. */
function randomFrom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const newSeed = (): number => 1000 + Math.floor(Math.random() * 9000);

function random(seed: number, deg: (d: number[]) => Pitch[]): Section[] {
  const rnd = randomFrom(seed);
  const pick = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
  /** `count` notes within the octave by steps and thirds, never the same note twice running, home on the tonic. */
  const walk = (count: number): Pitch[] => {
    const out = [0];
    while (out.length < count - 1) {
      const at = out[out.length - 1];
      const last = out.length === count - 2; // the next to last note leads home, so it can't be the tonic
      out.push(pick([-2, -1, 1, 2].map((s) => at + s).filter((d) => d >= (last ? 1 : 0) && d <= 7)));
    }
    return deg([...out, 0]);
  };
  const shapes: [Shape, string][] = [["even", "Even tone"], ["swell", "Swells"], ["dip", "Loud, soft, loud"], ["waves", "Waves"]];
  const first = pick(shapes);
  const second = pick(shapes.filter((s) => s !== first));
  const slurred = pick<2 | 4>([2, 4]);
  const grow = pick([[1, 2, 3, 4], [4, 3, 2, 1], [2, 3, 4, 2], [1, 3, 2, 4]]);
  const [low, high] = pick([[0, 4], [0, 2], [2, 4], [4, 7], [0, 7]]);
  const others = [
    { label: `${second[1]}, 8 beats`, notes: walk(6), bars: 2, shape: second[0] },
    { label: `${slurred === 2 ? "Two" : "Four"} notes a bow`, notes: walk(4 * slurred), bars: 1, perBow: slurred },
    { label: `Bows of ${grow.map((b) => 4 * b).join(", ")} beats`, notes: deg([low, high, low, high]), bars: grow },
    { label: "Wandering notes, 4 beats", notes: walk(8), bars: 1 },
  ];
  others.splice(Math.floor(rnd() * others.length), 1); // three of the four, in a random order
  const sections: Section[] = [
    { label: `Open strings, ${first[1].toLowerCase()}`, open: true, notes: strings(pick(["CGDA", "ADGC", "GDAD", "DGCG", "CGDG"])), bars: 2, shape: first[0] },
  ];
  while (others.length) sections.push(others.splice(Math.floor(rnd() * others.length), 1)[0]);
  return sections.map((s, i) => ({ ...s, label: `${i + 1}. ${s.label}` }));
}

const dynamics = (d: string) => `<direction placement="below"><direction-type><dynamics><${d}/></dynamics></direction-type></direction>`;
const wedge = (type: string) => `<direction placement="below"><direction-type><wedge type="${type}" number="1"/></direction-type></direction>`;

/**
 * Loudness marks for one bow: what goes before each bar's notes. Every hairpin stays
 * inside its bar, because the score drawing garbles one that runs on to the next line.
 */
function loudness(shape: Shape, bars: number, bow: number): string[] {
  if (shape === "even") return Array<string>(bars).fill("");
  const levels = { swell: "pfp", dip: "fpf", waves: bow % 2 ? "fp" : "pf" }[shape]; // from, (through,) to
  const legs = levels.length - 1;
  return Array.from({ length: bars }, (_, b) => {
    const leg = Math.floor((b * legs) / bars);
    const starts = b === Math.ceil((leg * bars) / legs);
    return dynamics(starts ? levels[leg] : "mf") + wedge(levels[leg] === "p" ? "crescendo" : "diminuendo");
  });
}

const NOTE_TYPE = { 1: "whole", 2: "half", 4: "quarter" };

/** One bow as the insides of its bars. */
function bowBars(notes: Pitch[], bars: number, shape: Shape, bow: number, fifths: number): string[] {
  const marks = loudness(shape, bars, bow);
  const alters = keyAlters(fifths);
  return marks.map((mark, b) => {
    const seen = new Map<string, number>(); // accidentals already shown in this bar
    let x = mark;
    notes.forEach((n, i) => {
      const at = `${n.step}${n.octave}`;
      const shown = seen.get(at) ?? alters[n.step];
      seen.set(at, n.alter);
      const ties = [...(b > 0 ? ["stop"] : []), ...(b < bars - 1 ? ["start"] : [])];
      let marksOn = ties.map((t) => `<tied type="${t}"/>`).join("");
      if (notes.length > 1 && i === 0) marksOn += '<slur type="start" number="1"/>';
      if (notes.length > 1 && i === notes.length - 1) marksOn += '<slur type="stop" number="1"/>';
      if (b === 0 && i === 0) marksOn += `<technical><${bow % 2 ? "up" : "down"}-bow/></technical>`;
      x +=
        `<note>${pitchXml(n)}<duration>${4 / notes.length}</duration>${ties.map((t) => `<tie type="${t}"/>`).join("")}` +
        `<voice>1</voice><type>${NOTE_TYPE[notes.length as 1 | 2 | 4]}</type>` +
        (n.alter !== shown && b === 0 ? `<accidental>${ACC[n.alter]}</accidental>` : "") +
        (marksOn ? `<notations>${marksOn}</notations>` : "") + "</note>";
    });
    return mark ? x + wedge("stop") : x;
  });
}

/** The warmup for a key: its title, MusicXML and section names. The seed matters only for the random pattern. */
export function longTones(k: Key, mode: Mode, patternId: string, seed: number): { title: string; xml: string; sections: string[] } {
  const pattern = PATTERNS.find((p) => p.id === patternId);
  if (!pattern) throw new Error(`Unknown pattern: ${patternId}`);
  const deg = (d: number[]) => inKey(k, mode, d);
  const sections = patternId === RANDOM ? random(seed, deg) : planned(patternId, deg);
  const measures: string[] = [];
  let signature = "";
  sections.forEach((s, si) => {
    const fifths = s.open ? 0 : k.fifths;
    const perBow = s.perBow ?? 1;
    const bars: string[] = [];
    for (let bow = 0; bow * perBow < s.notes.length; bow++) {
      const length = typeof s.bars === "number" ? s.bars : s.bars[bow];
      bars.push(...bowBars(s.notes.slice(bow * perBow, (bow + 1) * perBow), length, s.shape ?? "even", bow, fifths));
    }
    bars.push('<note><rest measure="yes"/><duration>4</duration><voice>1</voice></note>');
    bars.forEach((body, bi) => {
      let x = `<measure number="${measures.length + 1}">`;
      if (bi === 0) {
        if (si > 0) x += '<print new-system="yes"/>';
        const sig = `<key><fifths>${fifths}</fifths><mode>${s.open || mode === "major" ? "major" : "minor"}</mode></key>`;
        const changed = sig !== signature;
        signature = sig;
        if (si === 0) x += `<attributes><divisions>1</divisions>${sig}<time><beats>4</beats><beat-type>4</beat-type></time>${CLEFS.bass[0]}</attributes>`;
        else if (changed) x += `<attributes>${sig}</attributes>`;
        x += `<direction placement="above"><direction-type><words font-weight="bold">${s.label}</words></direction-type></direction>`;
        if (si === 0)
          x += '<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>60</per-minute></metronome></direction-type><sound tempo="60"/></direction>';
      }
      x += body;
      if (bi === bars.length - 1)
        x += `<barline location="right"><bar-style>${si === sections.length - 1 ? "light-heavy" : "light-light"}</bar-style></barline>`;
      measures.push(x + "</measure>");
    });
  });
  const name = pattern.name.replace(/\b[a-z](?!nd\b)/g, (c) => c.toUpperCase());
  const keyName = `${k.name} ${MODE_NAMES[mode].replace(/\b\w/g, (c) => c.toUpperCase())}`;
  let title = `Long Tones in ${keyName}: ${name}`;
  if (patternId === RANDOM) title = `Long Tones ${seed}, ${keyName}`; // short, so the number shows on a phone
  else if (sections.every((s) => s.open)) title = `Long Tones: ${name}`;
  return { title, xml: scoreXml(title, measures), sections: sections.map((s) => s.label) };
}
