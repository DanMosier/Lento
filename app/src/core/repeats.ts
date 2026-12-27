/**
 * Repeats: the order a score's measures are played in (repeat signs, 1st/2nd endings, D.C. and D.S.), and a score
 * laid out in that order, so playback and the checks of your playing can treat it as one long piece.
 *
 * Two kinds of beat meet here. A written beat is a place on the page, as in Score. A played beat counts from the
 * start of playing, so a passage played twice has two of them for each written one.
 */
import type { HoldSettings } from "./holds";
import { REPEATS_READ_ONCE, type Score, type ScoreNote } from "./score";

export interface Bar {
  forward: boolean;
  backward: number; // how many times the passage is played (a repeat sign's `times`); 0 for no repeat sign
  endingStart: number[] | null; // the numbers over a first/second ending that starts here
  endingStop: boolean;
  jump: "capo" | "segno" | null; // D.C. or D.S. at the end of this measure
  segno: boolean;
  toCoda: boolean;
  coda: boolean;
  fine: boolean;
}

const kids = (el: Element, tag: string): Element[] => Array.from(el.children).filter((c) => c.localName === tag);
const barCache = new WeakMap<Document, Bar[]>();

/** Repeat signs, endings and jumps of each measure, from whichever part has them. */
export function readBars(doc: Document): Bar[] {
  const known = barCache.get(doc);
  if (known) return known;
  const bars: Bar[] = [];
  for (const part of kids(doc.documentElement, "part"))
    kids(part, "measure").forEach((m, i) => {
      const b = (bars[i] ??= { forward: false, backward: 0, endingStart: null, endingStop: false, jump: null, segno: false, toCoda: false, coda: false, fine: false });
      for (const el of Array.from(m.children)) {
        if (el.localName === "barline") {
          const r = kids(el, "repeat")[0];
          if (r?.getAttribute("direction") === "forward") b.forward = true;
          if (r?.getAttribute("direction") === "backward") b.backward = Math.max(b.backward, 2, Math.round(Number(r.getAttribute("times"))) || 0);
          const e = kids(el, "ending")[0];
          if (e?.getAttribute("type") === "start") b.endingStart = (e.getAttribute("number") ?? "1").split(/[^0-9]+/).filter(Boolean).map(Number);
          else if (e) b.endingStop = true;
        } else if (el.localName === "sound" || el.localName === "direction") {
          const s = el.localName === "sound" ? el : kids(el, "sound")[0];
          if (!s) continue;
          if (s.getAttribute("dacapo") === "yes") b.jump = "capo";
          if (s.hasAttribute("dalsegno")) b.jump = "segno";
          if (s.hasAttribute("segno")) b.segno = true;
          if (s.hasAttribute("tocoda")) b.toCoda = true;
          if (s.hasAttribute("coda")) b.coda = true;
          if (s.hasAttribute("fine")) b.fine = true;
        }
      }
    });
  barCache.set(doc, bars);
  return bars;
}

export const hasRepeats = (doc: Document): boolean => readBars(doc).some((b) => b.backward > 0);
export const hasJumps = (doc: Document): boolean => readBars(doc).some((b) => b.jump);

export interface RouteOptions {
  repeats: boolean; // take the written repeats; false: straight through, last endings only
  jumps?: boolean; // take D.C. and D.S. too
  from?: number; // the first and last measure to play
  to?: number;
}

/**
 * The measures in the order they're played. A repeat or jump back to before `from` isn't taken: a passage picked out
 * of the middle of one is played once (with the last ending, unless it starts on another one).
 */
export function playOrder(doc: Document, count: number, { repeats, jumps = false, from = 0, to = count - 1 }: RouteOptions): number[] {
  const bars = readBars(doc);
  const end = Math.min(to + 1, count);
  const lastOfEnding = (at: number): number => {
    let i = at;
    while (i + 1 < count && !bars[i]?.endingStop && !bars[i + 1]?.endingStart) i++;
    return i;
  };
  const route: number[] = [];
  let start: number | null = from === 0 || startsRepeat(bars, from) ? from : null; // where the next repeat sign goes back to
  let pass = 1;
  let replaying = false; // after a D.C. or D.S.: repeats aren't taken again, and Fine and the coda sign count
  for (let i = from; i < end && route.length < 20000; ) {
    const b = bars[i];
    if (b?.forward && i !== start) [start, pass] = [i, 1];
    const again: boolean = repeats && !replaying && start !== null;
    if (b?.endingStart) {
      const last = lastOfEnding(i);
      const goesBack = bars.slice(i, last + 1).some((x) => x.backward > 0);
      const other = !!bars[last + 1]?.endingStart && last + 1 < end && !(start === null && i === from);
      if (goesBack && (again ? !b.endingStart.includes(pass) : other)) {
        i = last + 1; // not this time round
        continue;
      }
    }
    route.push(i);
    if (again && b?.backward) {
      if (pass < b.backward || inEndingOf(bars, i, pass)) {
        pass++;
        i = start!;
        continue;
      }
      [start, pass] = [i + 1, 1];
    } else if (b?.backward || (b?.endingStop && pass > 1)) [start, pass] = [i + 1, 1];
    if (replaying) {
      if (b?.fine) break;
      const coda = b?.toCoda ? bars.findIndex((x, k) => k > i && x.coda) : -1;
      if (coda >= 0) {
        i = coda;
        continue;
      }
    } else if (jumps && b?.jump) {
      const back = b.jump === "capo" ? 0 : bars.findLastIndex((x, k) => k <= i && x.segno);
      if (back >= from) {
        [i, start, pass, replaying] = [back, back, 1, true];
        continue;
      }
    }
    i++;
  }
  return route;
}

/** Does a repeated passage start at measure `i`: at a repeat sign, or right after the last one ended? */
function startsRepeat(bars: Bar[], i: number): boolean {
  const before = bars[i - 1];
  return !!bars[i]?.forward || (!bars[i]?.endingStart && !!(before?.backward || before?.endingStop));
}

/** Is the repeat sign at `i` in an ending for this pass, with another ending after it? Then the music goes back again. */
function inEndingOf(bars: Bar[], i: number, pass: number): boolean {
  if (!bars[i + 1]?.endingStart) return false;
  let k = i;
  while (k > 0 && !bars[k].endingStart) k--;
  return !!bars[k].endingStart?.includes(pass);
}

// ---- a score laid out as it's played ----

/**
 * A score in played order: every beat in it (notes, tempos, measureStarts) is a played beat, and `measures` has a
 * passage's measures again each time it's played. Its notes keep the measureIndex and XML elements of the page.
 */
export interface PlayedScore extends Score {
  /** The measures (indexes on the page) in the order they're played. */
  route: number[];
  /** The place on the page of a played beat. */
  writtenBeat(beat: number): number;
  /** The played beat of a place on the page: the one nearest `near` (the first time by default), or null if it's never played. */
  playedBeat(written: number, near?: number): number | null;
}

/** A run of measures played one after the other, as on the page. */
interface Run {
  first: number; // measure indexes
  last: number;
  at: number; // played beat it starts on
  start: number; // written beats
  end: number;
  sec: number; // seconds and held beats played before it
  held: number;
}

/** The order to play measures `from` to `to` in, or null when that's just the way they're written. */
export function repeatOrder(doc: Document, count: number, from: number, to: number): number[] | null {
  if (!hasRepeats(doc) && !hasJumps(doc)) return null;
  const route = playOrder(doc, count, { repeats: true, jumps: true, from, to });
  return route.length === to - from + 1 && route.every((m, i) => m === from + i) ? null : route;
}

const playedCache = new WeakMap<Score, { key: string; played: PlayedScore }>();

/** `s` in the order `route`. `lead` is the part that says where each measure starts, so all parts keep together. */
export function inPlayedOrder(s: Score, route: number[], lead: Score = s): PlayedScore {
  const runs: Run[] = [];
  let at = 0;
  for (const m of route) {
    const [start, end] = [lead.measureStarts[m], lead.measureStarts[m + 1] ?? lead.totalBeats];
    const run = runs[runs.length - 1];
    if (run && m === run.last + 1) [run.last, run.end] = [m, end];
    else runs.push({ first: m, last: m, at, start, end, sec: 0, held: 0 });
    at += end - start;
  }
  const key = runs.map((r) => `${r.first}-${r.last}:${r.start}`).join();
  const known = playedCache.get(s);
  if (known?.key === key) return known.played;

  /** The run a played beat is in; where two meet, the later one, or with `ending` the one that ends there. */
  const runAt = (beat: number, ending = false, eps = 1e-9): Run => {
    let lo = 0;
    let hi = runs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ending ? runs[mid].at < beat - eps : runs[mid].at <= beat + eps) lo = mid;
      else hi = mid - 1;
    }
    return runs[lo];
  };
  const notes: ScoreNote[] = [];
  const tempos: [number, number][] = [];
  for (const r of runs) {
    const before = s.tempos.findLast((t) => t[0] <= r.start + 1e-9) ?? s.tempos[0];
    tempos.push([r.at, before[1]]);
    for (const [b, bpm] of s.tempos) if (b > r.start + 1e-9 && b < r.end - 1e-9) tempos.push([r.at + b - r.start, bpm]);
    for (const n of s.notes)
      if (n.beat >= r.start - 1e-9 && n.beat < r.end - 1e-9)
        notes.push({ ...n, index: notes.length, writtenIndex: n.index, beat: r.at + n.beat - r.start, duration: Math.min(n.duration, r.end - n.beat) });
  }
  const measureStarts: number[] = [];
  let beat = 0;
  for (const m of route) {
    measureStarts.push(beat);
    beat += (lead.measureStarts[m + 1] ?? lead.totalBeats) - lead.measureStarts[m];
  }

  const through = (f: (beat: number) => number, before: "sec" | "held", b: number, r: Run, from: (beat: number) => number = f): number => r[before] + f(r.start + b - r.at) - from(r.start);
  const played: PlayedScore = {
    ...s,
    route,
    notes,
    tempos,
    measures: route.map((m) => s.measures[m]),
    measureStarts,
    totalBeats: beat,
    warnings: s.warnings.filter((w) => w !== REPEATS_READ_ONCE),
    secondsAt: (b) => through(s.secondsAt, "sec", b, runAt(b)),
    soundEndAt: (b) => through(s.soundEndAt, "sec", b, runAt(b, true), s.secondsAt),
    heldBeat: (b) => through(s.heldBeat, "held", b, runAt(b)),
    setHolds(h: HoldSettings): void {
      s.setHolds(h);
      time();
    },
    writtenBeat(b) {
      const r = runAt(b, false, 2e-3);
      // never quite the run's end: on the page that's the next measure, which isn't what comes next
      return Math.max(r.start, Math.min(r.start + b - r.at, r.end - 2e-3));
    },
    playedBeat(written, near = 0) {
      const all = runs.filter((r) => written >= r.start - 1e-6 && written < r.end - 1e-6).map((r) => r.at + written - r.start);
      return all.length ? all.reduce((a, b) => (Math.abs(b - near) < Math.abs(a - near) ? b : a)) : null;
    },
  };
  /** Works out every run's and note's seconds, from the written score's. */
  const time = (): void => {
    let [sec, held] = [0, 0];
    for (const r of runs) {
      [r.sec, r.held] = [sec, held];
      sec += s.secondsAt(r.end) - s.secondsAt(r.start);
      held += s.heldBeat(r.end) - s.heldBeat(r.start);
    }
    for (const n of notes) {
      n.startSec = played.secondsAt(n.beat);
      n.durationSec = played.soundEndAt(n.beat + n.duration) - n.startSec;
    }
  };
  time();
  playedCache.set(s, { key, played });
  return played;
}
