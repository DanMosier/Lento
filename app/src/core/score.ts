/**
 * Read one part of a MusicXML score into a flat list of notes with times.
 *
 * Shared by every feature of the app; features may import core, never each other.
 * Each note keeps its XML elements so results can be written back into a copy of
 * the score (for example colors). Mirrors lento_core/score.py.
 */
import { barNames, findMovements, type Movement } from "./movements";
import { unzipSync, strFromU8 } from "fflate";
import { cleanHolds, NO_HOLDS, type HoldSettings } from "./holds";

const STEP: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export const NOTE_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
export const DEFAULT_TEMPO = 90;
export const REPEATS_READ_ONCE = "The score has repeat signs. Notes are read once, as written; play repeats only once.";
const CELLO = /\b(cellos?|celli|violoncell[eio]s?|vc|vcs|vlc)\b/i; // English, Italian (Violoncelli) and French (Violoncelle) names
const BEAT_UNITS: Record<string, number> = { whole: 4, half: 2, quarter: 1, eighth: 0.5, "16th": 0.25 };

export function midiName(midi: number): string {
  const m = Math.round(midi);
  return `${NOTE_NAMES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;
}

export interface ScoreNote {
  index: number;
  midi: number;
  name: string;
  measure: string; // printed measure number
  measureIndex: number; // 0-based
  beat: number; // quarter notes from the start of the part
  beatInMeasure: number;
  duration: number; // quarter notes, ties merged
  startSec: number;
  durationSec: number;
  inChord: boolean; // part of a double stop
  voice: string;
  elements: Element[];
  writtenIndex?: number; // in a score laid out as it's played (core/repeats): this note's index in the written score
}

export interface PartInfo {
  id: string;
  name: string;
  /** General MIDI program (1-128), if the file gives one: helps pick the instrument sound. */
  program?: number;
  /** The instrument named in the file (score-instrument), if any. */
  instrument?: string;
}

export interface Score {
  title: string;
  partId: string;
  partName: string;
  parts: PartInfo[];
  notes: ScoreNote[];
  tempos: [number, number][]; // [beat, quarter notes per minute]
  timeSignature: [number, number];
  measures: string[]; // their names: the number, with the movement when numbers start again ("Courante m. 3")
  movements: Movement[]; // none unless bar numbers start again
  measureStarts: number[];
  totalBeats: number;
  doc: Document;
  warnings: string[];
  /** Seconds from the start to `beat`, at the written tempo, with fermatas held and caesuras paused (see setHolds). */
  secondsAt(beat: number): number;
  /** Like secondsAt, for a note that ends at `beat`: a caesura's pause right there is silence, not part of the note. */
  soundEndAt(beat: number): number;
  /** `beat` counted as played: a held fermata counts for more beats, a caesura's pause adds beats. */
  heldBeat(beat: number): number;
  /** How long fermatas are held and caesuras pause; recomputes every note's startSec and durationSec. */
  setHolds(h: HoldSettings): void;
  /** The fermatas and caesuras found in the score (in every part, so all parts keep together). */
  holdMarks: HoldMarks;
  measureRange(first: string, last: string): [number, number];
}

function num(text: string | null | undefined, fallback = 0): number {
  const v = parseFloat((text ?? "").trim());
  return Number.isFinite(v) ? v : fallback;
}

function childText(el: Element, path: string): string | null {
  let cur: Element | null = el;
  for (const tag of path.split("/")) {
    if (!cur) return null;
    cur = Array.from(cur.children).find((c) => c.localName === tag) ?? null;
  }
  return cur ? cur.textContent : null;
}

function child(el: Element, tag: string): Element | null {
  return Array.from(el.children).find((c) => c.localName === tag) ?? null;
}

function children(el: Element, tag: string): Element[] {
  return Array.from(el.children).filter((c) => c.localName === tag);
}

/** Read a .musicxml/.xml file's text or a compressed .mxl file's bytes into XML text. */
export function scoreText(name: string, data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (!isZip) return new TextDecoder().decode(bytes);
  const files = unzipSync(bytes);
  let target: string | undefined;
  const container = files["META-INF/container.xml"];
  if (container) {
    const m = /full-path="([^"]+)"/.exec(strFromU8(container));
    if (m) target = m[1];
  }
  target ??= Object.keys(files).find((n) => /\.(xml|musicxml)$/i.test(n) && !n.startsWith("META-INF"));
  if (!target || !files[target]) throw new Error(`${name}: no score found inside the .mxl file`);
  return strFromU8(files[target]);
}

function scorePart(sp: Element): PartInfo {
  const id = sp.getAttribute("id") ?? "";
  const name = (childText(sp, "part-name") || childText(sp, "score-instrument/instrument-name") || id).trim();
  const program = parseInt(childText(sp, "midi-instrument/midi-program") ?? "", 10);
  const instrument = (childText(sp, "score-instrument/instrument-name") ?? "").trim();
  return { id, name, ...(program > 0 ? { program } : {}), ...(instrument ? { instrument } : {}) };
}

export function listParts(doc: Document): PartInfo[] {
  const info = new Map<string, PartInfo>();
  for (const sp of Array.from(doc.getElementsByTagName("score-part"))) info.set(sp.getAttribute("id") ?? "", scorePart(sp));
  return children(doc.documentElement, "part").map((p) => {
    const id = p.getAttribute("id") ?? "";
    return info.get(id) ?? { id, name: id };
  });
}

/** A tempo mark's speed in quarter notes per minute: its sound tempo, else its printed metronome mark; null if neither. */
function tempoOf(el: Element): number | null {
  if (el.localName === "sound") return num(el.getAttribute("tempo")) || null;
  const snd = child(el, "sound");
  if (snd?.hasAttribute("tempo")) return num(snd.getAttribute("tempo")) || null;
  for (const dt of children(el, "direction-type")) {
    const met = child(dt, "metronome");
    const perMinute = met ? childText(met, "per-minute") : null;
    if (!met || !perMinute) continue;
    let unit = BEAT_UNITS[(childText(met, "beat-unit") ?? "quarter").trim()] ?? 1;
    if (child(met, "beat-unit-dot")) unit *= 1.5;
    const bpm = num(/\d+(?:\.\d+)?/.exec(perMinute)?.[0] ?? ""); // "c. 72" is 72
    if (bpm > 0) return bpm * unit;
  }
  return null;
}

/**
 * Every tempo mark in the score, from all parts, as [measure index, quarter notes into the measure, quarter notes per
 * minute]. A mark at the same place in several parts counts once, as the earliest part has it.
 */
function scoreTempoMarks(doc: Document): [number, number, number][] {
  // kept per document, since each part of a big score is read in turn (code that changes tempos calls forgetTempos)
  let marks = tempoCache.get(doc);
  if (!marks) tempoCache.set(doc, (marks = readTempoMarks(doc)));
  return marks;
}
const tempoCache = new WeakMap<Document, [number, number, number][]>();

/** Drops what scoreTempoMarks kept for `doc`, after its tempo marks changed. */
export function forgetTempos(doc: Document): void {
  tempoCache.delete(doc);
}

function readTempoMarks(doc: Document): [number, number, number][] {
  const seen = new Map<string, [number, number, number]>();
  for (const partEl of children(doc.documentElement, "part")) {
    let divisions = 1;
    children(partEl, "measure").forEach((mEl, mIdx) => {
      const kids = Array.from(mEl.children);
      // most measures have no tempo mark: only those that do are walked note by note
      if (!kids.some(maybeTempo)) {
        for (const el of kids) if (el.localName === "attributes") divisions = num(childText(el, "divisions"), 0) || divisions;
        return;
      }
      let pos = 0;
      for (const el of kids) {
        const tag = el.localName;
        if (tag === "attributes") divisions = num(childText(el, "divisions"), 0) || divisions;
        else if (tag === "direction" || tag === "sound") {
          const bpm = tempoOf(el);
          const key = `${mIdx}:${pos.toFixed(4)}`;
          if (bpm != null && !seen.has(key)) seen.set(key, [mIdx, pos, bpm]);
        } else if (tag === "backup") pos -= num(childText(el, "duration")) / divisions;
        else if (tag === "forward") pos += num(childText(el, "duration")) / divisions;
        else if (tag === "note" && !child(el, "grace") && !child(el, "cue") && !child(el, "chord")) pos += num(childText(el, "duration")) / divisions;
      }
    });
  }
  return [...seen.values()];
}

/** A quick look for a tempo in a measure's child: a sound tempo, or a direction with one or a metronome mark. */
function maybeTempo(el: Element): boolean {
  if (el.localName === "sound") return el.hasAttribute("tempo");
  if (el.localName !== "direction") return false;
  for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
    if (c.localName === "sound" && c.hasAttribute("tempo")) return true;
    if (c.localName === "direction-type") for (let d = c.firstElementChild; d; d = d.nextElementSibling) if (d.localName === "metronome") return true;
  }
  return false;
}

/** Usual speeds (quarter notes per minute) for tempo words, most specific first (Larghetto before Largo). */
const TEMPO_WORDS: [RegExp, number][] = [
  [/\bprestissimo\b/i, 200],
  [/\bpresto\b/i, 176],
  [/\bvivacissimo\b/i, 168],
  [/\bvivace\b/i, 152],
  [/\ballegretto\b/i, 108],
  [/\ballegro\b/i, 128],
  [/\bmoderato\b/i, 100],
  [/\bandantino\b/i, 88],
  [/\bandante\b/i, 80],
  [/\badagietto\b/i, 72],
  [/\badagio\b/i, 66],
  [/\blarghetto\b/i, 60],
  [/\blargo\b/i, 50],
  [/\blento\b/i, 52],
  [/\bgrave\b/i, 40],
];

/**
 * For a score with no tempo number: a usual speed for the tempo word written at its start (in the first two measures
 * of any part), else in its title, such as "Larghetto". Null when there is none.
 */
function tempoFromWords(doc: Document, title: string): { word: string; bpm: number } | null {
  const texts: string[] = [];
  for (const partEl of children(doc.documentElement, "part"))
    for (const mEl of children(partEl, "measure").slice(0, 2))
      for (const w of Array.from(mEl.getElementsByTagName("words"))) if (!w.getAttribute("id")?.startsWith("lento-check")) texts.push(w.textContent ?? "");
  texts.push(title);
  for (const text of texts)
    for (const [re, bpm] of TEMPO_WORDS) {
      const m = re.exec(text);
      if (m) return { word: m[0][0].toUpperCase() + m[0].slice(1).toLowerCase(), bpm };
    }
  return null;
}

/**
 * Parse one part. `part` is a part id or part of its name; without it the first
 * part named like a cello is used, else the first part. Tempo marks come from every part of the score (or of
 * `tempoDoc`, the whole score, when `xml` is a copy holding only some of its parts), so all parts play at the
 * tempo the score gives, whichever part has it written.
 */
export function parseScore(
  xml: string | Document,
  part?: string,
  fallbackTitle = "Untitled",
  holds: HoldSettings = NO_HOLDS,
  tempoDoc?: Document,
): Score {
  const doc = typeof xml === "string" ? new DOMParser().parseFromString(xml, "application/xml") : xml;
  const root = doc.documentElement;
  if (!root || root.localName === "parsererror" || doc.getElementsByTagName("parsererror").length) {
    throw new Error("this file is not valid MusicXML");
  }
  if (root.localName === "score-timewise") throw new Error("timewise MusicXML is not supported; export as partwise");
  if (root.localName !== "score-partwise") throw new Error("this file is not a MusicXML score");

  const title = (childText(root, "work/work-title") || childText(root, "movement-title") || fallbackTitle).trim();
  const parts = listParts(doc);
  if (!parts.length) throw new Error("the score has no parts");
  let chosen: PartInfo | undefined;
  if (part) {
    chosen = parts.find((p) => p.id === part || p.name.toLowerCase().includes(part.toLowerCase()));
    if (!chosen) throw new Error(`no part matches "${part}"; parts are: ${parts.map((p) => p.name).join(", ")}`);
  } else {
    chosen = defaultPart(parts);
  }
  const partEl = children(root, "part").find((p) => (p.getAttribute("id") ?? "") === chosen!.id)!;

  const warnings: string[] = [];
  const notes: ScoreNote[] = [];
  const tempos: [number, number][] = [];
  const measures: string[] = [];
  const measureStarts: number[] = [];
  let timeSignature: [number, number] = [4, 4];
  let divisions = 1;
  let transpose = 0;
  let cursor = 0;
  const openTies = new Map<string, ScoreNote>();
  let sawRepeat = false;

  const bars = children(partEl, "measure");
  const numbers = bars.map((m, i) => m.getAttribute("number") ?? String(i + 1));
  const movements = findMovements(numbers, tempoDoc ?? doc);
  const names = barNames(numbers, movements);
  bars.forEach((mEl, mIdx) => {
    const mNum = names[mIdx];
    measures.push(mNum);
    measureStarts.push(cursor);
    let pos = cursor;
    let furthest = cursor;
    let lastOnset = cursor;
    for (const el of Array.from(mEl.children)) {
      const tag = el.localName;
      if (tag === "attributes") {
        const d = num(childText(el, "divisions"), 0);
        if (d > 0) divisions = d;
        const tr = child(el, "transpose");
        if (tr) transpose = Math.round(num(childText(tr, "chromatic"))) + 12 * Math.round(num(childText(tr, "octave-change")));
        const time = child(el, "time");
        if (time && childText(time, "beats")) {
          timeSignature = [Math.round(num(childText(time, "beats"), 4)) || 4, Math.round(num(childText(time, "beat-type"), 4)) || 4];
        }
      } else if (tag === "barline" && child(el, "repeat")) {
        sawRepeat = true;
      } else if (tag === "backup") {
        pos -= num(childText(el, "duration")) / divisions;
      } else if (tag === "forward") {
        pos += num(childText(el, "duration")) / divisions;
        furthest = Math.max(furthest, pos);
      } else if (tag === "note") {
        if (child(el, "grace") || child(el, "cue")) continue;
        const dur = num(childText(el, "duration")) / divisions;
        const chord = !!child(el, "chord");
        const onset = chord ? lastOnset : pos;
        if (!chord) {
          lastOnset = pos;
          pos += dur;
          furthest = Math.max(furthest, pos);
        }
        const pitch = child(el, "pitch");
        if (child(el, "rest") || !pitch) continue;
        const midi =
          12 * (Math.round(num(childText(pitch, "octave"), 4)) + 1) +
          (STEP[(childText(pitch, "step") ?? "C").trim().toUpperCase()] ?? 0) +
          Math.round(num(childText(pitch, "alter"))) +
          transpose;
        const voice = (childText(el, "voice") ?? "1").trim();
        const tieTypes = new Set(children(el, "tie").map((t) => t.getAttribute("type")));
        const key = `${voice}:${midi}`;
        const held = openTies.get(key);
        if (tieTypes.has("stop") && held) {
          held.duration = onset + dur - held.beat;
          held.elements.push(el);
          if (!tieTypes.has("start")) openTies.delete(key);
          continue;
        }
        const note: ScoreNote = {
          index: notes.length,
          midi,
          name: midiName(midi),
          measure: mNum,
          measureIndex: mIdx,
          beat: onset,
          beatInMeasure: onset - cursor,
          duration: dur,
          startSec: 0,
          durationSec: 0,
          inChord: chord,
          voice,
          elements: [el],
        };
        notes.push(note);
        if (tieTypes.has("start")) openTies.set(key, note);
      }
    }
    if (furthest > cursor) cursor = furthest;
  });

  if (sawRepeat) warnings.push(REPEATS_READ_ONCE);
  // Tempo marks usually sit in the score's first part only, so they're read from every part, not just this one
  for (const [m, offset, bpm] of scoreTempoMarks(tempoDoc ?? doc)) if (m < measureStarts.length) tempos.push([measureStarts[m] + offset, bpm]);
  tempos.sort((a, b) => a[0] - b[0]);
  if (!tempos.length) {
    const guess = tempoFromWords(tempoDoc ?? doc, title);
    tempos.push([0, guess?.bpm ?? DEFAULT_TEMPO]);
    warnings.push(
      guess
        ? `No tempo number in the score; using ${guess.bpm} quarter notes per minute for "${guess.word}".`
        : `No tempo marking found; assuming ${DEFAULT_TEMPO} quarter notes per minute.`,
    );
  } else if (tempos[0][0] > 0) tempos.unshift([0, tempos[0][1]]);

  const byOnset = new Map<string, ScoreNote[]>();
  for (const n of notes) {
    const k = n.beat.toFixed(6);
    byOnset.set(k, [...(byOnset.get(k) ?? []), n]);
  }
  for (const group of byOnset.values()) if (group.length > 1) group.forEach((n) => (n.inChord = true));
  notes.sort((a, b) => a.beat - b.beat || b.midi - a.midi);
  notes.forEach((n, i) => (n.index = i));

  const baseSeconds = (beat: number): number => {
    let secs = 0;
    let lastBeat = 0;
    let bpm = tempos[0][1];
    for (const [tb, tbpm] of tempos.slice(1)) {
      if (tb >= beat) break;
      secs += ((tb - lastBeat) * 60) / bpm;
      lastBeat = tb;
      bpm = tbpm;
    }
    return secs + ((beat - lastBeat) * 60) / bpm;
  };
  const bpmAt = (beat: number): number => {
    let bpm = tempos[0][1];
    for (const [tb, tbpm] of tempos) if (tb <= beat + 1e-9) bpm = tbpm;
    return bpm;
  };
  const marks = scoreHoldMarks(doc, partEl);
  const plan = { stretches: [] as Stretch[], beatPre: [0], secPre: [0], maxLen: 0 };
  const extra = (beat: number, sec: boolean): number => {
    const list = plan.stretches;
    if (!list.length) return 0;
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].to <= beat) lo = mid + 1;
      else hi = mid;
    }
    let total = sec ? plan.secPre[lo] : plan.beatPre[lo]; // stretches wholly before `beat`
    for (let i = lo; i < list.length && list[i].to < beat + plan.maxLen; i++) {
      const st = list[i];
      if (st.from < beat) total += (Math.min(beat, st.to) - st.from) * (sec ? st.secPerBeat : st.beats);
    }
    return total;
  };
  const secondsAt = (beat: number): number => baseSeconds(beat) + extra(beat, true);
  const soundEndAt = (beat: number): number => {
    let t = secondsAt(beat);
    for (const st of plan.stretches) if (st.pause && Math.abs(st.to - beat) < 1e-6) t -= (st.to - st.from) * st.secPerBeat;
    return t;
  };
  const heldBeat = (beat: number): number => beat + extra(beat, false);
  const setHolds = (h: HoldSettings): void => {
    plan.stretches = holdStretches(marks, cleanHolds(h), tempos, bpmAt);
    plan.beatPre = [0];
    plan.secPre = [0];
    plan.maxLen = 0;
    for (const st of plan.stretches) {
      plan.beatPre.push(plan.beatPre[plan.beatPre.length - 1] + (st.to - st.from) * st.beats);
      plan.secPre.push(plan.secPre[plan.secPre.length - 1] + (st.to - st.from) * st.secPerBeat);
      plan.maxLen = Math.max(plan.maxLen, st.to - st.from);
    }
    plan.maxLen += 1e-6;
    for (const n of notes) {
      n.startSec = secondsAt(n.beat);
      n.durationSec = soundEndAt(n.beat + n.duration) - n.startSec;
    }
  };
  setHolds(holds);

  return {
    title,
    partId: chosen.id,
    partName: chosen.name,
    parts,
    notes,
    tempos,
    timeSignature,
    measures,
    movements,
    measureStarts,
    totalBeats: cursor,
    doc,
    warnings,
    secondsAt,
    soundEndAt,
    heldBeat,
    setHolds,
    holdMarks: marks,
    measureRange(first: string, last: string): [number, number] {
      const a = measures.indexOf(first);
      const b = measures.lastIndexOf(last);
      if (a < 0) throw new Error(`measure ${first} is not in the score`);
      if (b < 0) throw new Error(`measure ${last} is not in the score`);
      return [a, b];
    },
  };
}

/**
 * The score as MusicXML with only the given parts kept. The sheet renderer gets this instead of the whole file:
 * loading and drawing all 19 parts of an orchestral score took minutes on a phone.
 */
export function partXml(doc: Document, partIds: string | string[]): string {
  const keep = new Set(typeof partIds === "string" ? [partIds] : partIds);
  const root = doc.documentElement;
  const out = new XMLSerializer();
  let body = "";
  for (const child of Array.from(root.children)) {
    if (child.localName === "part" && !keep.has(child.getAttribute("id") ?? "")) continue;
    if (child.localName === "part-list") {
      const list = child.cloneNode(false) as Element;
      for (const item of Array.from(child.children))
        if (item.localName === "score-part" && keep.has(item.getAttribute("id") ?? "")) list.appendChild(item.cloneNode(true));
      body += out.serializeToString(list);
    } else body += out.serializeToString(child);
  }
  const attrs = Array.from(root.attributes).map((a) => ` ${a.name}="${a.value.replace(/"/g, "&quot;")}"`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?><${root.localName}${attrs}>${body}</${root.localName}>`;
}

/** The part practised when nobody chose one: the first part named like a cello, else the first part. */
export function defaultPart(parts: PartInfo[]): PartInfo {
  return parts.find((p) => CELLO.test(p.name)) ?? parts[0];
}

/**
 * The parts of a score, read from its part list alone, so a part picker can show before the whole
 * (possibly huge) file is parsed. Falls back to a full parse when the part list can't be cut out.
 */
export function quickPartList(xml: string): PartInfo[] {
  const a = xml.indexOf("<part-list");
  const b = xml.indexOf("</part-list>", a);
  if (a >= 0 && b > a) {
    const doc = new DOMParser().parseFromString(xml.slice(a, b + 12), "application/xml");
    if (!doc.getElementsByTagName("parsererror").length) {
      const parts = Array.from(doc.getElementsByTagName("score-part")).map(scorePart);
      if (parts.length) return parts;
    }
  }
  return listParts(new DOMParser().parseFromString(xml, "application/xml"));
}

export interface HoldMarks {
  /** Beat spans held under a fermata, merged across parts, in order. */
  fermatas: [number, number][];
  /** Beats where a pause comes before the next note: a caesura (full pause) or breath mark (half). */
  pauses: { beat: number; breath: boolean }[];
}

/** A stretch of the timeline that lasts longer than written: each beat in it adds `beats` beats and `secPerBeat` seconds. */
interface Stretch {
  from: number;
  to: number;
  beats: number;
  secPerBeat: number;
  pause: boolean;
}

const PAUSE_SPAN = 1 / 1024; // a pause is a very slow sliver of beat just before the note after it, so time never jumps

function holdStretches(marks: HoldMarks, h: HoldSettings, tempos: [number, number][], bpmAt: (b: number) => number): Stretch[] {
  const out: Stretch[] = [];
  if (h.fermata > 1)
    for (const [from, to] of marks.fermatas) {
      // a file that slows down for the fermata itself (a tempo change at it and another by its end) is played as written
      const slows = tempos.some((t) => t[0] > 0 && t[0] >= from - 1e-6 && t[0] < to - 1e-6) && tempos.some((t) => t[0] > from + 1e-6 && t[0] <= to + 1e-6);
      if (!slows && to > from) out.push({ from, to, beats: h.fermata - 1, secPerBeat: ((h.fermata - 1) * 60) / bpmAt(from), pause: false });
    }
  if (h.caesura > 0)
    for (const p of marks.pauses) {
      const beats = (p.breath ? h.caesura / 2 : h.caesura) / PAUSE_SPAN;
      out.push({ from: p.beat - PAUSE_SPAN, to: p.beat, beats, secPerBeat: (beats * 60) / bpmAt(p.beat - PAUSE_SPAN), pause: true });
    }
  return out.sort((a, b) => a.to - b.to);
}

const markCache = new WeakMap<Document, HoldMarks>();

/** Fermatas and caesuras in every part of the score (read once per document, and only if it has any). */
export function scoreHoldMarks(doc: Document, fallbackPart?: Element): HoldMarks {
  const known = markCache.get(doc);
  if (known) return known;
  const marks: HoldMarks = { fermatas: [], pauses: [] };
  const any = ["fermata", "caesura", "breath-mark"].some((t) => doc.getElementsByTagName(t).length > 0);
  if (any) {
    const spans: [number, number][] = [];
    const pauses = new Map<string, { beat: number; breath: boolean }>();
    const parts = doc.documentElement ? children(doc.documentElement, "part") : [];
    for (const p of parts.length ? parts : fallbackPart ? [fallbackPart] : []) partHoldMarks(p, spans, pauses);
    spans.sort((a, b) => a[0] - b[0]);
    for (const s of spans) {
      const last = marks.fermatas[marks.fermatas.length - 1];
      if (last && s[0] <= last[1] + 1e-6) last[1] = Math.max(last[1], s[1]);
      else marks.fermatas.push([s[0], s[1]]);
    }
    marks.pauses = [...pauses.values()].sort((a, b) => a.beat - b.beat);
  }
  markCache.set(doc, marks);
  return marks;
}

/** Walks one part's measures as parseScore does, noting where fermatas, caesuras and breath marks fall. */
function partHoldMarks(partEl: Element, spans: [number, number][], pauses: Map<string, { beat: number; breath: boolean }>): void {
  let divisions = 1;
  let cursor = 0;
  for (const mEl of children(partEl, "measure")) {
    let pos = cursor;
    let furthest = cursor;
    let lastOnset = cursor;
    for (const el of Array.from(mEl.children)) {
      const tag = el.localName;
      if (tag === "attributes") {
        const d = num(childText(el, "divisions"), 0);
        if (d > 0) divisions = d;
      } else if (tag === "backup") {
        pos -= num(childText(el, "duration")) / divisions;
      } else if (tag === "forward") {
        pos += num(childText(el, "duration")) / divisions;
        furthest = Math.max(furthest, pos);
      } else if (tag === "barline" && child(el, "fermata") && furthest > lastOnset) {
        spans.push([lastOnset, furthest]); // a fermata over the barline holds the last notes before it
      } else if (tag === "note") {
        if (child(el, "grace") || child(el, "cue")) continue;
        const dur = num(childText(el, "duration")) / divisions;
        const chord = !!child(el, "chord");
        const onset = chord ? lastOnset : pos;
        if (!chord) {
          lastOnset = pos;
          pos += dur;
          furthest = Math.max(furthest, pos);
        }
        for (const nt of children(el, "notations")) {
          if (child(nt, "fermata") && dur > 0) spans.push([onset, onset + dur]);
          for (const art of children(nt, "articulations")) {
            const caesura = !!child(art, "caesura");
            if (!caesura && !child(art, "breath-mark")) continue;
            const end = onset + dur;
            const k = end.toFixed(6);
            const had = pauses.get(k);
            pauses.set(k, { beat: end, breath: !caesura && (had ? had.breath : true) });
          }
        }
      }
    }
    if (furthest > cursor) cursor = furthest;
  }
}

const CHECK_MARK = /<direction\b[^>]*>\s*<direction-type>\s*<words\b[^>]*\bid="lento-check-[^"]*"[^>]*>[^<]*<\/words>\s*<\/direction-type>\s*<\/direction>/g;

/**
 * The score without the converter's check marks: the "check: …" notes it writes above measures it flagged, for the
 * Review window (see lento_convertpdf/marks.py). Practice leaves them out. A quick look first, so a score without
 * any costs nothing.
 */
export function withoutCheckMarks(xml: string): string {
  return xml.includes('"lento-check-') ? xml.replace(CHECK_MARK, "") : xml;
}
