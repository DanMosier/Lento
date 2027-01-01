/**
 * Dynamics feedback: did the forte come out louder than the piano, and did the crescendo grow?
 *
 * A microphone can't say "that was mezzo-forte": the level depends on the device, the distance and the instrument. So a
 * take is only ever compared with itself: neighbouring marked passages with each other, and a crescendo's end with its
 * start. The typical level of a passage is used, never its loudest or quietest moment, and the difference is judged in
 * decibels, so a take played all at one level isn't stretched to look like pp to ff. Kept apart from the accuracy score.
 */
import { movementAt, shortRange } from "../core/movements";
import type { Score } from "../core/score";
import { theilSen, type Analysis } from "./analyze";

const LEVELS = ["pppp", "ppp", "pp", "p", "mp", "mf", "f", "ff", "fff", "ffff"];
/** Marks that hit one note and then leave the music at another level. */
const AFTER: Record<string, string> = { fp: "p", sfp: "p", sfpp: "pp" };

// What counts as a difference. A cellist has about 23 dB from pp to ff, and notes played alike still differ by several
// dB from string to string, so small differences say nothing. Not yet tuned on real takes.
const NEEDED = [0, 2, 3.5, 5]; // dB for marks one, two, and three or more steps apart (p to mp is one step)
const SAME = 1.5; // dB: closer than this is "about the same"
const SWELL = 3; // dB a crescendo or diminuendo should change by
const MIN_NOTES = 3;
const MIN_BEATS = 2;
const WORDS_REACH = 8; // measures a written "cresc." can last until the next mark
const FAR_APART = 7; // semitones between two passages' average pitch: other strings, so the comparison is rough

export interface LevelMark {
  beat: number; // on the page
  level: number; // index in LEVELS
  text: string;
}
export interface Hairpin {
  from: number; // beats on the page
  to: number;
  up: boolean;
}

const kids = (el: Element, tag: string): Element[] => Array.from(el.children).filter((c) => c.localName === tag);
const num = (el: Element | undefined): number => parseFloat(el?.textContent ?? "") || 0;

/** The p, f, crescendo... of the score's part, as places on the page. */
export function readDynamics(score: Score): { marks: LevelMark[]; hairpins: Hairpin[] } {
  const part = kids(score.doc.documentElement, "part").find((p) => p.getAttribute("id") === score.partId);
  const marks: LevelMark[] = [];
  const hairpins: Hairpin[] = [];
  const words: Hairpin[] = [];
  const open = new Map<string, { from: number; up: boolean }>();
  let divisions = 1;
  kids(part ?? score.doc.documentElement, "measure").forEach((m, i) => {
    let pos = score.measureStarts[i] ?? score.totalBeats;
    for (const el of Array.from(m.children)) {
      const tag = el.localName;
      const length = num(kids(el, "duration")[0]) / divisions;
      if (tag === "attributes") divisions = num(kids(el, "divisions")[0]) || divisions;
      else if (tag === "backup") pos -= length;
      else if (tag === "forward") pos += length;
      else if (tag === "note" && !kids(el, "grace").length && !kids(el, "cue").length && !kids(el, "chord").length) pos += length;
      else if (tag === "direction") {
        const at = pos + num(kids(el, "offset")[0]) / divisions;
        for (const type of kids(el, "direction-type").flatMap((d) => Array.from(d.children))) {
          if (type.localName === "dynamics") {
            for (const d of Array.from(type.children)) {
              const level = LEVELS.indexOf(AFTER[d.localName] ?? d.localName);
              if (level >= 0) marks.push({ beat: at, level, text: d.localName });
            }
          } else if (type.localName === "wedge") {
            const id = type.getAttribute("number") ?? "1";
            const kind = type.getAttribute("type");
            const started = open.get(id);
            if (kind === "crescendo" || kind === "diminuendo") open.set(id, { from: at, up: kind === "crescendo" });
            else if (kind === "stop" && started) {
              if (at > started.from) hairpins.push({ ...started, to: at });
              open.delete(id);
            }
          } else if (type.localName === "words" && !type.getAttribute("id")?.startsWith("lento-check")) {
            const down = /\b(dim|dimin|diminuendo|decresc|decrescendo)\b/i.test(type.textContent ?? "");
            if (down || /\b(cresc|crescendo)\b/i.test(type.textContent ?? "")) words.push({ from: at, to: at, up: !down });
          }
        }
      }
    }
  });
  marks.sort((a, b) => a.beat - b.beat);
  // a written "cresc." lasts until the next mark; without one soon after, there's no telling where it ends
  for (const w of words) {
    const bar = score.measureStarts.findLastIndex((b) => b <= w.from + 1e-6);
    const limit = score.measureStarts[bar + WORDS_REACH] ?? score.totalBeats;
    const ends = [...marks.map((m) => m.beat), ...hairpins.map((h) => h.from), ...words.map((x) => x.from)].filter((b) => b > w.from + 1e-6);
    const to = Math.min(...ends);
    if (to <= limit && !hairpins.some((h) => h.from <= w.from + 1e-6 && h.to > w.from + 1e-6)) hairpins.push({ ...w, to });
  }
  return { marks, hairpins: hairpins.sort((a, b) => a.from - b.from) };
}

export interface LoudPoint {
  beat: number; // as played: a repeat has beats of its own
  db: number; // 0 is the loudest moment of the take
  measureIndex: number;
}
export interface Passage {
  text: string; // the mark: "p", "mf"
  level: number;
  db: number; // its typical level
  pitch: number;
  from: number; // played beats
  to: number;
  fromMeasure: number; // measure indexes on the page
  toMeasure: number;
}
export interface Swell {
  up: boolean;
  from: number;
  to: number;
}
export interface Check {
  ok: boolean;
  text: string;
  fromMeasure: number;
  toMeasure: number;
}
export interface Dynamics {
  headline: string;
  checks: Check[];
  notes: string[];
  points: LoudPoint[];
  passages: Passage[];
  swells: Swell[];
}

const median = (v: number[]): number => {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

interface Heard extends LoudPoint {
  at: number; // beat on the page
  note: number;
  midi: number;
}

/** What the take's loudness says about the written dynamics; null when too little was heard. */
export function checkDynamics(a: Analysis): Dynamics | null {
  const { score } = a;
  const { marks, hairpins } = readDynamics(score);
  const heard: Heard[] = [];
  for (const r of a.results) {
    if (!r.loud?.length || r.status === "missed" || r.status === "not_played") continue;
    const page = score.measureStarts[r.note.measureIndex] + r.beatInMeasure;
    r.loud.forEach((db, i) => {
      const into = ((i + 0.5) / r.loud!.length) * r.note.duration;
      heard.push({ beat: r.note.beat + into, at: page + into, db, note: r.index, midi: r.writtenMidi, measureIndex: r.note.measureIndex });
    });
  }
  if (new Set(heard.map((h) => h.note)).size < MIN_NOTES) return null;
  heard.sort((p, q) => p.beat - q.beat);

  // runs of the take under one mark, or inside one crescendo or diminuendo
  const runs: { mark?: LevelMark; pin?: Hairpin; all: Heard[] }[] = [];
  for (const h of heard) {
    const pin = hairpins.find((x) => h.at >= x.from - 1e-6 && h.at < x.to - 1e-6);
    let mark = marks.findLast((m) => m.beat <= h.at + 1e-6);
    if (mark && mark.beat < score.measureStarts[score.movements[movementAt(score.movements, h.measureIndex)]?.start ?? 0] - 1e-6) mark = undefined; // the last movement's mark
    if (pin || (mark && hairpins.some((x) => x.from >= mark!.beat - 1e-6 && x.to <= h.at + 1e-6 && x.to > mark!.beat + 1e-6))) mark = undefined; // after a crescendo the level isn't known until the next mark
    const run = runs[runs.length - 1];
    const last = run?.all[run.all.length - 1];
    const jumped = !!last && Math.abs(h.at - last.at - (h.beat - last.beat)) > 1e-3; // a repeat went back
    if (run && !jumped && run.pin === pin && run.mark?.level === mark?.level) run.all.push(h);
    else runs.push({ mark, pin, all: [h] });
  }

  const name = (i: number, j: number): string => (score.movements.length ? (i === j ? score.measures[i] : shortRange(score.measures[i], score.measures[j])) : score.measures[i] === score.measures[j] ? `measure ${score.measures[i]}` : `measures ${score.measures[i]}–${score.measures[j]}`);
  const dB = (v: number): string => (Math.abs(v) < 1 ? "less than 1 dB" : `${Math.round(Math.abs(v))} dB`);
  const passages: Passage[] = [];
  const swells: Swell[] = [];
  const checks: Check[] = [];
  let short = 0;
  let rough = false;
  for (const { mark, pin, all } of runs) {
    const [first, last] = [all[0], all[all.length - 1]];
    const bars = all.map((h) => h.measureIndex);
    const [fromMeasure, toMeasure] = [Math.min(...bars), Math.max(...bars)];
    const notes = new Set(all.map((h) => h.note)).size;
    const beats = last.beat - first.beat;
    if (pin) {
      swells.push({ up: pin.up, from: first.beat, to: last.beat });
      // the line must rest on enough of the crescendo: a few notes, or one long one
      if (all.length < 4 || beats < MIN_BEATS * 0.7) {
        short++;
        continue;
      }
      const slope = theilSen(all.map((h) => h.beat), all.map((h) => h.db))?.[0] ?? 0;
      const change = slope * beats * (pin.up ? 1 : -1);
      const what = pin.up ? "crescendo" : "diminuendo";
      const where = `The ${what} in ${name(fromMeasure, toMeasure)}`;
      const text =
        change >= SWELL
          ? `${where} ${pin.up ? "grew" : "faded"} by ${dB(change)}.`
          : change > -SAME
            ? change < SAME
              ? `${where} stayed at about the same level.`
              : `${where} only ${pin.up ? "grew" : "faded"} by ${dB(change)}.`
            : `${where} got ${pin.up ? "softer" : "louder"} by ${dB(change)} instead.`;
      checks.push({ ok: change >= SWELL, text, fromMeasure, toMeasure });
    } else if (mark) {
      if (notes < MIN_NOTES || beats < MIN_BEATS * 0.7) {
        short++;
        continue;
      }
      const p: Passage = { text: LEVELS[mark.level], level: mark.level, db: median(all.map((h) => h.db)), pitch: median(all.map((h) => h.midi)), from: first.beat, to: last.beat, fromMeasure, toMeasure };
      const before = passages[passages.length - 1];
      passages.push(p);
      if (!before || before.level === p.level || movementAt(score.movements, before.toMeasure) !== movementAt(score.movements, fromMeasure)) continue;
      const louder = p.level > before.level;
      const diff = (p.db - before.db) * (louder ? 1 : -1);
      const ok = diff >= NEEDED[Math.min(3, Math.abs(p.level - before.level))];
      const far = Math.abs(p.pitch - before.pitch) > FAR_APART;
      rough ||= far;
      const [here, there] = [`The ${p.text} in ${name(fromMeasure, toMeasure)}`, `the ${before.text} before it (${name(before.fromMeasure, before.toMeasure)})`];
      const way = louder ? "louder" : "softer";
      const text = ok
        ? `${here} was ${dB(diff)} ${way} than ${there}.`
        : diff >= SAME
          ? `${here} was only ${dB(diff)} ${way} than ${there}.`
          : diff > -SAME
            ? `${here} was about as loud as ${there}.`
            : `${here} was ${dB(diff)} ${louder ? "softer" : "louder"} than ${there}, not ${way}.`;
      checks.push({ ok, text: far ? `${text.slice(0, -1)} (played on other strings, so a rough comparison).` : text, fromMeasure: Math.min(fromMeasure, before.fromMeasure), toMeasure: Math.max(toMeasure, before.toMeasure) });
    }
  }

  const good = checks.filter((c) => c.ok).length;
  const notes: string[] = [];
  let headline: string;
  if (!marks.length && !hairpins.length) headline = "This part has no dynamics written in its file, so there is nothing to compare. The line shows how loud you played.";
  else if (checks.length) headline = `${good} of ${checks.length} change${checks.length > 1 ? "s" : ""} in dynamics came through clearly.`;
  else headline = "No change in dynamics could be compared in this take: it needs two differently marked passages, or a crescendo, of a few notes each.";
  if (short && checks.length) notes.push(`${short} short passage${short > 1 ? "s were" : " was"} left out: too few notes to judge.`);
  if (!hairpins.length && marks.length && Array.from(score.doc.getElementsByTagName("software")).some((s) => /homr/i.test(s.textContent ?? "")))
    notes.push("No crescendos are checked: converting a PDF doesn't read them yet, so this score's file has none.");
  return { headline, checks, notes, points: heard.map(({ beat, db, measureIndex }) => ({ beat, db, measureIndex })), passages, swells };
}

/** Was the microphone overloaded? Its loudest notes are then cut off at the same level, so a forte looks softer than it was. */
export function overloaded(samples: Float32Array): boolean {
  let n = 0;
  for (const v of samples) if (v > 0.985 || v < -0.985) n++;
  return n > samples.length * 0.0005;
}

/** What can make a take's loudness wrong, in words. */
export function recordingNotes(how: { levelled: boolean; overloaded: boolean; playedAlong: boolean }): string[] {
  const out: string[] = [];
  if (how.levelled) out.push("This device evens out the microphone's volume by itself and won't turn that off, so differences look smaller than they were.");
  if (how.overloaded) out.push("The microphone was overloaded in the loudest places, so they look softer than they were. Move it a little further away.");
  if (how.playedAlong) out.push("The other parts were playing while you recorded. Unless you wore headphones, the microphone heard them too.");
  return out;
}
