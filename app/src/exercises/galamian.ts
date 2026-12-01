/**
 * A full Galamian-style practice day for one key (about 100 bars), in the order of Galamian's scale system:
 *   Part 1: the scale one octave on each string; the three-octave scale détaché, martelé, spiccato, dotted, reversed
 *           dotted, with a moving accent, then accelerating from 2 to 24 notes per beat (Feuillard No. 19 fingering).
 *   Part 2: five arpeggios from the tonic (triad, 6 chord, 6/4 chord, dominant 7th, diminished 7th).
 *   Part 3: the other mode: a major day turns to its parallel melodic minor, a minor day to its relative major,
 *           with the scale and the triad in three positions.
 *   Part 4: a two-octave chromatic scale.   Part 5: thirds, sixths and octaves.
 */
import {
  ACC, CLEF_NAMES, CLEFS, LEDGER_W, MAJ, MEL, MODE_NAMES, NAT, PREF, STEPS, cheapest, degree, keyAlters, ledgers,
  midi, noteName, octaveAtLeast, pitchXml, scaleRun, scoreXml, updown,
} from "./music";
import type { Clef, Key, Mode, Pitch, Step } from "./music";

const D = 48; // divisions per quarter note
const BAR = 4 * D;
const TYPE_OF: Record<number, [string, number]> = {
  192: ["whole", 0], 144: ["half", 1], 96: ["half", 0], 72: ["quarter", 1], 48: ["quarter", 0], 36: ["eighth", 1],
  24: ["eighth", 0], 18: ["16th", 1], 12: ["16th", 0], 6: ["32nd", 0], 3: ["64th", 0],
};
// notes per beat → (duration, type, time modification, tuplet group, beams)
const SPEC: Record<number, [number, string, [number, number] | null, number, number]> = {
  2: [24, "eighth", null, 0, 1], 3: [16, "eighth", [3, 2], 3, 1], 4: [12, "16th", null, 0, 2], 6: [8, "16th", [6, 4], 6, 2],
  8: [6, "32nd", null, 0, 3], 12: [4, "32nd", [6, 4], 6, 3], 24: [2, "64th", [6, 4], 6, 4],
};
/** Feuillard, Daily Exercises No. 19, for a three-octave scale (22 notes up, 21 down): finger 1 on the 2nd note, then a
 * new position every three notes; coming down, 4 starts each group of three. */
const FING3: string[] = [
  ...Array.from({ length: 22 }, (_, i) => (i >= 1 && (i - 1) % 3 === 0 ? "1" : i === 21 ? "4" : "")),
  ...Array.from({ length: 21 }, (_, j) => ((42 - (j + 22)) % 3 === 0 && 42 - (j + 22) >= 3 ? "4" : "")),
];

interface Ev {
  n: Pitch[];
  dur: number;
  type?: string;
  tm?: [number, number] | null;
  beams?: number;
  beam?: string | null;
  slur?: string;
  tup?: string | null;
  artic?: string[];
  fing?: string;
  tie?: string;
  hook?: string;
  rest?: boolean;
  fixclef?: Clef;
  clef?: Clef;
}
type Section = [label: string, tempo: number | null, ev: Ev[]];

/** The parallel minor of each major key, spelled so it reads easily (D♭ major → C♯ minor, A♭ → G♯). */
const PARALLEL_MINOR: Record<string, [Step, number, number]> = {
  c: ["C", 0, -3], g: ["G", 0, -2], d: ["D", 0, -1], a: ["A", 0, 0], e: ["E", 0, 1], b: ["B", 0, 2], "f-sharp": ["F", 1, 3],
  "d-flat": ["C", 1, 4], "a-flat": ["G", 1, 5], "e-flat": ["E", -1, -6], "b-flat": ["B", -1, -5], f: ["F", 0, -4],
};

const MAJOR_ARPS: [string, [number, number][], number][] = [
  ["Major triad", [[0, 0], [2, 4], [4, 7]], 3], ["6 chord", [[0, 0], [2, 4], [5, 9]], 3], ["6/4 chord", [[0, 0], [3, 5], [5, 9]], 3],
  ["Dominant 7th", [[0, 0], [2, 4], [4, 7], [6, 10]], 4], ["Diminished 7th", [[0, 0], [2, 3], [4, 6], [5, 9]], 4],
];
const MINOR_ARPS: [string, [number, number][], number][] = [
  ["Minor triad", [[0, 0], [2, 3], [4, 7]], 3], ["6 chord", [[0, 0], [2, 3], [5, 8]], 3], ["6/4 chord", [[0, 0], [3, 5], [5, 8]], 3],
  ["Dominant 7th", [[0, 0], [2, 4], [4, 7], [6, 10]], 4], ["Diminished 7th", [[0, 0], [2, 3], [4, 6], [5, 9]], 4],
];
const MINOR_INV: [string, [number, number][]][] = [
  ["root position", [[0, 0], [2, 3], [4, 7]]], ["first inversion", [[2, 3], [4, 7], [7, 12]]], ["second inversion", [[4, 7], [7, 12], [9, 15]]],
];
const MAJOR_INV: [string, [number, number][]][] = [
  ["root position", [[0, 0], [2, 4], [4, 7]]], ["first inversion", [[2, 4], [4, 7], [7, 12]]], ["second inversion", [[4, 7], [7, 12], [9, 16]]],
];
const OPEN: [string, number][] = [["C", 36], ["G", 43], ["D", 50], ["A", 57]];
const SHARPS: [Step, number][] = [["C", 0], ["C", 1], ["D", 0], ["D", 1], ["E", 0], ["F", 0], ["F", 1], ["G", 0], ["G", 1], ["A", 0], ["A", 1], ["B", 0]];
const FLATS: [Step, number][] = [["C", 0], ["D", -1], ["D", 0], ["E", -1], ["E", 0], ["F", 0], ["G", -1], ["G", 0], ["A", -1], ["A", 0], ["B", -1], ["B", 0]];
const PC: Record<Step, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** The practice day for a key in a mode: returns its title and MusicXML. */
export function galamianDay(k: Key, mode: Mode): { title: string; xml: string } {
  const sections: Section[] = [];

  function finish(ev: Ev[], fin: Pitch, slurFromLast = false): void {
    const t = ev.reduce((s, e) => s + e.dur, 0);
    const rem = (((-t) % D) + D) % D;
    if (rem) {
      const a: Ev = { n: [fin], dur: rem, tie: "start" };
      if (slurFromLast) a.slur = "stop";
      ev.push(a, { n: [fin], dur: D, tie: "stop" });
    } else ev.push({ n: [fin], dur: D });
  }
  /** N notes per beat; slur: slur each beat; artic: on every note; accentShift: the accent moves one note each beat. */
  function grouped(label: string, tempo: number | null, notes: Pitch[], N: number,
    o: { slur?: boolean; artic?: string; accentShift?: boolean; fing?: string[] } = {}): void {
    const slur = o.slur ?? true;
    const [unit, typ, tm, tg, beams] = SPEC[N];
    const ev: Ev[] = [];
    const body = notes.slice(0, -1);
    body.forEach((n, i) => {
      const g = Math.floor(i / N);
      const kk = i % N;
      const grp = body.slice(g * N, (g + 1) * N);
      const last = kk === grp.length - 1;
      const e: Ev = { n: [n], dur: unit, type: typ, tm, beams, beam: grp.length > 1 ? (kk === 0 ? "begin" : last ? "end" : "continue") : null };
      if (slur && grp.length > 1) {
        if (kk === 0) e.slur = "start";
        else if (last && grp.length === N) e.slur = "stop";
      }
      if (tm) {
        const t = kk % tg;
        e.tup = t === 0 ? "start" : t === tg - 1 || last ? "stop" : null;
      }
      const a: string[] = [];
      if (o.artic) a.push(o.artic);
      if (o.accentShift && kk === g % N) a.push("accent");
      if (a.length) e.artic = a;
      if (o.fing?.[i]) e.fing = o.fing[i];
      ev.push(e);
    });
    const partial = body.length % N;
    finish(ev, notes[notes.length - 1], slur && partial > 1);
    if (slur && partial === 1) delete ev[ev.length - (ev[ev.length - 1].tie ? 3 : 2)].slur;
    sections.push([label, tempo, ev]);
  }
  function dotted(label: string, notes: Pitch[], snap = false, fing?: string[]): void {
    const ev: Ev[] = [];
    notes.slice(0, -1).forEach((n, i) => {
      const first = i % 2 === 0;
      const long = (first && !snap) || (!first && snap);
      const e: Ev = { n: [n], dur: long ? 36 : 12, beams: long ? 1 : 2, beam: first ? "begin" : "end" };
      if (!long) e.hook = first ? "forward hook" : "backward hook";
      if (fing?.[i]) e.fing = fing[i];
      ev.push(e);
    });
    finish(ev, notes[notes.length - 1]);
    sections.push([label, null, ev]);
  }
  function chords(label: string, pairs: [Pitch, Pitch][], dur: number, clef?: Clef): void {
    sections.push([label, null, pairs.map((p) => ({ n: [...p], dur, fixclef: clef }))]);
  }

  // ---- the keys ----
  const isMajor = mode === "major";
  const { up: UP, down: DOWN } = STEPS[mode];
  const TL = k.step, TA = k.alter;
  const TO = octaveAtLeast(TL, TA, 36); // lowest tonic on the cello
  const nm = (n: Pitch) => noteName(n.step, n.alter);
  // Part 3's key: the parallel melodic minor of a major key, or the relative major of a minor one
  let OL: Step, OA: number, OF: number;
  if (isMajor) [OL, OA, OF] = PARALLEL_MINOR[k.id];
  else {
    const r = degree(TL, TA, TO, 2, 3);
    [OL, OA, OF] = [r.step, r.alter, k.fifths];
  }
  const OO = octaveAtLeast(OL, OA, 36);
  const OName = noteName(OL, OA);
  const homeScale = (o: number, steps: number[], start: number, count: number) => scaleRun(TL, TA, o, count, steps, start);

  const SC3 = updown(homeScale(TO, UP, 0, 22), homeScale(TO, DOWN, 0, 22));
  const otherSteps = isMajor ? { up: MEL, down: NAT } : { up: MAJ, down: MAJ };
  const OTHER3 = updown(scaleRun(OL, OA, OO, 22, otherSteps.up), scaleRun(OL, OA, OO, 22, otherSteps.down));

  function chordArp(L0: Step, a0: number, o0: number, degs: [number, number][]): Pitch[] {
    const up: Pitch[] = [];
    for (let o = 0; o < 3; o++) for (const [d, sm] of degs) up.push(degree(L0, a0, o0, d + 7 * o, sm + 12 * o));
    up.push(degree(L0, a0, o0, 21, 36));
    return updown(up);
  }
  function chrom(): Pitch[] {
    const scale = new Map<number, Pitch>();
    for (const n of homeScale(TO, UP, 0, 15)) scale.set(n.midi, n);
    const base = midi(TL, TA, TO);
    const up: Pitch[] = [];
    const dn: Pitch[] = [];
    for (let i = 0; i < 25; i++) {
      const m = base + i;
      for (const [lst, out] of [[SHARPS, up], [FLATS, dn]] as const) {
        const s = scale.get(m);
        if (s) out.push(s);
        else {
          const [L, a] = lst[m % 12];
          out.push({ step: L, alter: a, octave: Math.floor((m - PC[L] - a) / 12) - 1, midi: m });
        }
      }
    }
    return [...up, ...dn.reverse().slice(1)];
  }
  /** One octave of the key from its lowest note at or above an open string. */
  function fromString(lo: number): Pitch[] {
    for (let d = 0; d < 40; d++) {
      if (degree(TL, TA, TO, d, 12 * Math.floor(d / 7) + UP[d % 7]).midi >= lo)
        return updown(homeScale(TO, UP, d, 8), homeScale(TO, DOWN, d, 8));
    }
    return [];
  }

  // ---- the day ----
  OPEN.forEach(([st, lo], i) => {
    const lab = i === 0 ? `Part 1 · Scales. 1. Sul ${st}, one octave on one string` : `1. Sul ${st}`;
    grouped(lab, i === 0 ? 60 : null, fromString(lo), 2, { slur: true });
  });
  grouped("2. Three-octave scale, détaché (fingering: Feuillard No. 19)", null, SC3, 4, { slur: false, fing: FING3 });
  grouped("3. Martelé (stop the bow after each note)", null, SC3, 2, { slur: false, artic: "accent", fing: FING3 });
  grouped("4. Spiccato (off the string)", null, SC3, 4, { slur: false, artic: "staccato", fing: FING3 });
  dotted("5. Dotted rhythm (long–short)", SC3, false, FING3);
  dotted("6. Reversed dotted rhythm (short–long)", SC3, true, FING3);
  grouped("7. Moving accent (1st note, then 2nd, 3rd, 4th)", null, SC3, 4, { slur: false, accentShift: true, fing: FING3 });
  for (const N of [2, 3, 4, 6, 8, 12, 24])
    grouped(`8. Acceleration, ${N} notes per beat, one slur per beat`, N === 2 ? 40 : null, SC3, N, { fing: FING3 });

  const spell = (L0: Step, a0: number, o0: number, degs: [number, number][]) =>
    degs.map(([d, sm]) => nm(degree(L0, a0, o0, d, sm))).join("–");
  (isMajor ? MAJOR_ARPS : MINOR_ARPS).forEach(([lab, degs, N], i) => {
    grouped(`${i === 0 ? "Part 2 · Arpeggios. 9. " : "9. "}${lab} (${spell(TL, TA, TO, degs)})`, i === 0 ? 60 : null, chordArp(TL, TA, TO, degs), N);
  });
  const keyChange = sections.length;
  const otherMode = isMajor ? "minor" : "major";
  grouped(isMajor ? `Part 3 · ${OName} minor. 10. Melodic minor scale, 3 octaves` : `Part 3 · ${OName} major. 10. Major scale, 3 octaves`,
    null, OTHER3, 4, { fing: FING3 });
  for (const [lab, degs] of isMajor ? MINOR_INV : MAJOR_INV)
    grouped(`11. ${OName} ${otherMode} arpeggio, ${lab} (${spell(OL, OA, OO, degs)})`, null, chordArp(OL, OA, OO, degs), 3);
  const back = sections.length;
  grouped("Part 4 · Chromatic. 12. Chromatic scale, 2 octaves", null, chrom(), 4);

  // Double stops on the key's notes (as they come down, for melodic minor)
  const at = (o0: number, d: number) => degree(TL, TA, o0, d, 12 * Math.floor(d / 7) + DOWN[d % 7]);
  function ds(o0: number, start: number, count: number, interval: number): [Pitch, Pitch][] {
    const out: [Pitch, Pitch][] = [];
    for (let d = start; d < start + count; d++) out.push([at(o0, d), at(o0, d + interval)]);
    return updown(out);
  }
  let firstOctave = 0;
  while (at(TO, firstOctave).midi < 55) firstOctave++;
  const T3 = octaveAtLeast(TL, TA, 43); // thirds: tonic at or above G2 (the lower note on the G string)
  chords("Part 5 · Double stops, by ear. 13. Thirds", ds(T3, 0, 8, 2), 48);
  chords("14. Sixths", ds(TO, 0, 8, 5), 48);
  chords("15. Octaves, thumb position (G and D strings)", ds(TO, firstOctave, 5, 7), 96, "tenor");

  const inOther = (i: number) => keyChange <= i && i < back;
  const sectionFifths = (i: number) => (inOther(i) ? OF : k.fifths);
  const sectionMode = (i: number) => (inOther(i) ? otherMode : isMajor ? "major" : "minor");

  // ---- layout ----
  function clefsFor(ev: Ev[]): Clef[] {
    let t = 0;
    const pos: number[] = [];
    for (const e of ev) {
      pos.push(t % BAR === 0 ? 0 : t % D === 0 ? 1 : 2);
      t += e.dur;
    }
    const c0 = (e: Ev, c: Clef) => Math.max(...e.n.map((n) => ledgers(n, c)));
    const first = {} as Record<Clef, number>;
    for (const c of CLEF_NAMES) first[c] = LEDGER_W * c0(ev[0], c) ** 2 + PREF[c] + (c === "bass" ? 0 : 4);
    const cost: Record<Clef, number>[] = [first];
    const backs: Record<Clef, Clef>[] = [{} as Record<Clef, Clef>];
    for (let i = 1; i < ev.length; i++) {
      let ch = [2.5, 4.0, 8.0][pos[i]];
      if (ev[i].tie === "stop") ch = 1e9;
      const prev = cost[cost.length - 1];
      const row = {} as Record<Clef, number>;
      const br = {} as Record<Clef, Clef>;
      for (const c of CLEF_NAMES) {
        const b = cheapest((p) => prev[p] + (p === c ? 0 : ch));
        row[c] = prev[b] + (b === c ? 0 : ch) + LEDGER_W * c0(ev[i], c) ** 2 + PREF[c];
        br[c] = b;
      }
      cost.push(row);
      backs.push(br);
    }
    const last = cost[cost.length - 1];
    let c = cheapest((x) => last[x] + (x === "bass" ? 0 : 4));
    const out: Clef[] = [c];
    for (let i = ev.length - 1; i > 0; i--) {
      c = backs[i][c];
      out.push(c);
    }
    return out.reverse();
  }

  const meas: string[] = [];
  let mno = 0;
  let cur: Clef | null = null;
  let curKey = ""; // fifths and mode: a minor day's relative major has the same signature
  sections.forEach(([label, tempo, ev], si) => {
    const cl = clefsFor(ev);
    ev.forEach((e, i) => (e.clef = e.fixclef ?? cl[i]));
    let t = ev.reduce((s, e) => s + e.dur, 0);
    let r = (((-t) % BAR) + BAR) % BAR;
    if (r < D) r += BAR; // at least a beat of rest after each section
    while (r) {
      const take = Math.min(r, BAR - (t % BAR));
      ev.push({ n: [], rest: true, dur: take });
      t += take;
      r -= take;
    }
    const bars: Ev[][] = [[]];
    t = 0;
    for (const e of ev) {
      if (t && t % BAR === 0) bars.push([]);
      bars[bars.length - 1].push(e);
      t += e.dur;
    }
    bars.forEach((b, bi) => {
      mno++;
      let x = `<measure number="${mno}">`;
      if (bi === 0 && si > 0) x += '<print new-system="yes"/>';
      const fk = sectionFifths(si);
      let attr = "";
      if (mno === 1) attr += `<divisions>${D}</divisions>`;
      if (bi === 0 && `${fk} ${sectionMode(si)}` !== curKey) {
        attr += `<key><fifths>${fk}</fifths><mode>${sectionMode(si)}</mode></key>`;
        curKey = `${fk} ${sectionMode(si)}`;
      }
      if (mno === 1) attr += "<time><beats>4</beats><beat-type>4</beat-type></time>";
      if (attr) x += `<attributes>${attr}</attributes>`;
      if (bi === 0) {
        x += `<direction placement="above"><direction-type><words font-weight="bold">${label}</words></direction-type></direction>`;
        if (tempo)
          x += `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${tempo}</per-minute></metronome></direction-type><sound tempo="${tempo}"/></direction>`;
      }
      const state = new Map<string, number>();
      const KA = keyAlters(fk);
      for (const e of b) {
        if (e.rest) {
          let d = e.dur;
          if (d === BAR) x += `<note><rest measure="yes"/><duration>${d}</duration><voice>1</voice></note>`;
          else
            while (d) {
              const p = d >= 96 && (BAR - d) % 96 === 0 ? 96 : 48;
              x += `<note><rest/><duration>${p}</duration><voice>1</voice><type>${TYPE_OF[p][0]}</type></note>`;
              d -= p;
            }
          continue;
        }
        if (e.clef !== cur) {
          x += `<attributes>${CLEFS[e.clef!][0]}</attributes>`;
          cur = e.clef!;
        }
        [...e.n].sort((p, q) => p.midi - q.midi).forEach((n, j) => {
          let s = "<note>" + (j ? "<chord/>" : "") + pitchXml(n) + `<duration>${e.dur}</duration>`;
          if (e.tie) s += `<tie type="${e.tie}"/>`;
          const [ty, dots] = e.type ? [e.type, 0] : TYPE_OF[e.dur];
          s += `<voice>1</voice><type>${ty}</type>` + "<dot/>".repeat(dots);
          const sk = `${n.step}${n.octave}`;
          const prev = state.get(sk) ?? KA[n.step];
          if (n.alter !== prev && e.tie !== "stop") s += `<accidental>${ACC[n.alter]}</accidental>`;
          state.set(sk, n.alter);
          if (e.tm) s += `<time-modification><actual-notes>${e.tm[0]}</actual-notes><normal-notes>${e.tm[1]}</normal-notes></time-modification>`;
          if (j === 0 && e.beam)
            for (let lv = 1; lv <= e.beams!; lv++) s += `<beam number="${lv}">${lv === 2 && e.hook ? e.hook : e.beam}</beam>`;
          let no = "";
          if (j === 0) {
            if (e.tie) no += `<tied type="${e.tie}"/>`;
            if (e.slur) no += `<slur type="${e.slur}" number="1"/>`;
            if (e.tup) no += `<tuplet type="${e.tup}" bracket="no"/>`;
            if (e.artic) no += "<articulations>" + e.artic.map((a) => `<${a}/>`).join("") + "</articulations>";
            if (e.fing) no += `<technical><fingering>${e.fing}</fingering></technical>`;
          }
          if (no) s += `<notations>${no}</notations>`;
          x += s + "</note>";
        });
      }
      if (bi === bars.length - 1)
        x += `<barline location="right"><bar-style>${si === sections.length - 1 ? "light-heavy" : "light-light"}</bar-style></barline>`;
      meas.push(x + "</measure>");
    });
  });
  const modeTitle = isMajor ? "Major" : MODE_NAMES[mode].replace(/\b\w/g, (c) => c.toUpperCase());
  const title = `Galamian-Style Day in ${k.name} ${modeTitle}`;
  return { title, xml: scoreXml(title, meas) };
}

