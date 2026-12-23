/**
 * Matching a performance on video to the score.
 *
 * The performer plays the measures in some order (repeats taken or not, a cut): that order is the route. A tap says
 * "this place on the route sounds at this time in the video". Between two taps the score moves at the pace the
 * score itself would (even beats, unless it writes a tempo change), stretched to fit the time between them.
 *
 * Pure functions, no page and no video. Beats are quarter notes, as in Score.
 */

/** A place on the route: the `at`-th measure played, and how many quarter notes into it. */
export interface Place {
  at: number;
  beat: number;
}
export interface Tap extends Place {
  t: number; // seconds into the video
}

/** The parts of a Score this needs. */
export interface ScoreTime {
  measureStarts: number[];
  totalBeats: number;
  secondsAt(beat: number): number;
}

/** What to tap: each beat, or the start of every n-th measure. */
export type TapUnit = "beat" | 1 | 2 | 4;

const EPS = 1e-6;
export const comparePlaces = (a: Place, b: Place): number => a.at - b.at || (Math.abs(a.beat - b.beat) < EPS ? 0 : a.beat - b.beat);

// ---- the route ----

interface Bar {
  forward: boolean;
  backward: number; // how many times the passage is played (a repeat sign's `times`); 0 for no repeat sign
  endingStart: number[] | null; // the numbers over a first/second ending that starts here
  endingStop: boolean;
}

const kids = (el: Element, tag: string): Element[] => Array.from(el.children).filter((c) => c.localName === tag);

/** Repeat signs and endings of each measure, from whichever part has them. */
function readBars(doc: Document): Bar[] {
  const bars: Bar[] = [];
  for (const part of kids(doc.documentElement, "part"))
    kids(part, "measure").forEach((m, i) => {
      const b = (bars[i] ??= { forward: false, backward: 0, endingStart: null, endingStop: false });
      for (const line of kids(m, "barline")) {
        const r = kids(line, "repeat")[0];
        if (r?.getAttribute("direction") === "forward") b.forward = true;
        if (r?.getAttribute("direction") === "backward") b.backward = Math.max(b.backward, 2, Math.round(Number(r.getAttribute("times"))) || 0);
        const e = kids(line, "ending")[0];
        if (e?.getAttribute("type") === "start") b.endingStart = (e.getAttribute("number") ?? "1").split(/[^0-9]+/).filter(Boolean).map(Number);
        else if (e) b.endingStop = true;
      }
    });
  return bars;
}

export const hasRepeats = (doc: Document): boolean => readBars(doc).some((b) => b.backward > 0);

/** The measures in the order they're played: with the written repeats taken, or straight through (last endings only). */
export function writtenRoute(doc: Document, count: number, repeats: boolean): number[] {
  const bars = readBars(doc);
  const lastOfEnding = (from: number): number => {
    let i = from;
    while (i + 1 < count && !bars[i]?.endingStop && !bars[i + 1]?.endingStart) i++;
    return i;
  };
  const route: number[] = [];
  let start = 0; // where the next repeat sign goes back to
  let pass = 1;
  for (let i = 0; i < count && route.length < 20000; ) {
    const b = bars[i];
    if (b?.forward && i !== start) [start, pass] = [i, 1];
    if (b?.endingStart) {
      const last = lastOfEnding(i);
      const goesBack = bars.slice(i, last + 1).some((x) => x.backward > 0);
      if (goesBack && (repeats ? !b.endingStart.includes(pass) : !!bars[last + 1]?.endingStart)) {
        i = last + 1; // not this time round
        continue;
      }
    }
    route.push(i);
    if (repeats && b?.backward) {
      if (pass < b.backward || inEndingOf(bars, i, pass)) {
        pass++;
        i = start;
        continue;
      }
      [start, pass] = [i + 1, 1];
    } else if (b?.endingStop && pass > 1) [start, pass] = [i + 1, 1];
    i++;
  }
  return route;
}

/** Is the repeat sign at `i` in an ending for this pass, with another ending after it? Then the music goes back again. */
function inEndingOf(bars: Bar[], i: number, pass: number): boolean {
  if (!bars[i + 1]?.endingStart) return false;
  let k = i;
  while (k > 0 && !bars[k].endingStart) k--;
  return !!bars[k].endingStart?.includes(pass);
}

/** The route as runs of measures ([first, last], both played), for a small file. */
export function packRoute(route: number[]): [number, number][] {
  const out: [number, number][] = [];
  for (const m of route) {
    const run = out[out.length - 1];
    if (run && m === run[1] + 1) run[1] = m;
    else out.push([m, m]);
  }
  return out;
}
export const unpackRoute = (runs: [number, number][]): number[] => runs.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i));

/** The route when the performer leaves it at place `at` and goes to `measure`, carrying on from there as written. */
export function detour(route: number[], written: number[], at: number, measure: number): number[] {
  const k = written.lastIndexOf(measure);
  return [...route.slice(0, at), ...(k >= 0 ? written.slice(k) : [measure])];
}

// ---- what to tap next ----

/** A tapped beat's length in each measure, in quarter notes: 6/8, 9/8 and 12/8 are felt in dotted quarters. */
export function beatLengths(doc: Document, count: number): number[] {
  const out: number[] = [];
  const measures = kids(kids(doc.documentElement, "part")[0] ?? doc.documentElement, "measure");
  let len = 1;
  for (let i = 0; i < count; i++) {
    for (const a of measures[i] ? kids(measures[i], "attributes") : [])
      for (const time of kids(a, "time")) {
        const beats = parseInt(kids(time, "beats")[0]?.textContent ?? "", 10);
        const type = parseInt(kids(time, "beat-type")[0]?.textContent ?? "", 10);
        if (beats > 0 && type > 0) len = type >= 8 && beats > 3 && beats % 3 === 0 ? 12 / type : 4 / type;
      }
    out.push(len);
  }
  return out;
}

/** The next place to tap after `p`, or null at the end. Never skips the first measure after a jump. */
export function nextPlace(route: number[], score: ScoreTime, beatLen: number[], p: Place, unit: TapUnit): Place | null {
  if (unit === "beat") {
    const m = route[p.at];
    const beat = p.beat + beatLen[m];
    if (beat < measureLength(score, m) - 0.01) return { at: p.at, beat };
  }
  const n = unit === "beat" ? 1 : unit;
  let at = p.at;
  for (let i = 0; i < n; i++) {
    at++;
    if (at >= route.length) return null;
    if (route[at] !== route[at - 1] + 1) break;
  }
  return { at, beat: 0 };
}

export const measureLength = (s: ScoreTime, m: number): number => (s.measureStarts[m + 1] ?? s.totalBeats) - s.measureStarts[m];

// ---- taps ----

/** Adds a tap. Older taps that contradict it (an earlier place at a later time, or the reverse) make way for it. */
export function setTap(taps: Tap[], tap: Tap): Tap[] {
  const keep = taps.filter((x) => {
    const c = comparePlaces(x, tap);
    return c < 0 ? x.t < tap.t : c > 0 && x.t > tap.t;
  });
  return [...keep, tap].sort(comparePlaces);
}

/** Moves one tap by `dt` seconds, never past its neighbours. */
export function nudgeTap(taps: Tap[], i: number, dt: number): Tap[] {
  const lo = (taps[i - 1]?.t ?? -0.02) + 0.02;
  const hi = (taps[i + 1]?.t ?? Infinity) - 0.02;
  return taps.map((x, k) => (k === i ? { ...x, t: Math.min(Math.max(x.t + dt, lo), Math.max(lo, hi)) } : x));
}

export function shiftTaps(taps: Tap[], dt: number): Tap[] {
  const by = taps.length ? Math.max(dt, -taps[0].t) : 0; // the first one can't go before the video starts
  return taps.map((x) => ({ ...x, t: x.t + by }));
}

// ---- time in the video <-> place in the score ----

export class Timeline {
  /** Seconds along the route at the written tempo, to the start of each step (and to the end of the last). */
  private readonly along: number[] = [0];
  private readonly tapAlong: number[];
  private readonly tapTimes: number[];

  constructor(
    readonly score: ScoreTime,
    readonly route: number[],
    readonly taps: Tap[],
  ) {
    for (const m of route) {
      const from = score.measureStarts[m];
      this.along.push(this.along[this.along.length - 1] + Math.max(0, score.secondsAt(from + measureLength(score, m)) - score.secondsAt(from)));
    }
    this.tapAlong = taps.map((t) => this.alongAt(t));
    this.tapTimes = taps.map((t) => t.t);
  }

  alongAt(p: Place): number {
    if (p.at >= this.route.length) return this.along[this.route.length];
    const from = this.score.measureStarts[this.route[p.at]];
    return this.along[p.at] + this.score.secondsAt(from + p.beat) - this.score.secondsAt(from);
  }

  /** Video seconds per written second, over a few taps at the start or the end: for what lies outside the taps. */
  pace(end: "start" | "end"): number {
    const n = this.taps.length;
    if (n < 2) return 1;
    const [i, j] = end === "start" ? [0, Math.min(n - 1, 4)] : [Math.max(0, n - 5), n - 1];
    const d = this.tapAlong[j] - this.tapAlong[i];
    const p = d > EPS ? (this.taps[j].t - this.taps[i].t) / d : 1;
    return p > EPS ? p : 1;
  }

  /** When a place on the route sounds, in seconds into the video; null when nothing is timed yet. */
  timeOf(p: Place): number | null {
    const n = this.taps.length;
    if (!n) return null;
    const x = this.alongAt(p);
    const i = last(this.tapAlong, x);
    if (i < 0) return Math.max(0, this.taps[0].t - (this.tapAlong[0] - x) * this.pace("start"));
    if (i === n - 1) return this.taps[i].t + (x - this.tapAlong[i]) * this.pace("end");
    const d = this.tapAlong[i + 1] - this.tapAlong[i];
    return this.taps[i].t + (d > EPS ? (x - this.tapAlong[i]) / d : 0) * (this.taps[i + 1].t - this.taps[i].t);
  }

  /** The place heard at `t` seconds into the video; null before the music starts and after it ends. */
  placeAt(t: number): Place | null {
    const n = this.taps.length;
    if (!n) return null;
    const i = last(this.tapTimes, t);
    let x: number;
    if (i < 0) x = this.tapAlong[0] - (this.taps[0].t - t) / this.pace("start");
    else if (i === n - 1) x = this.tapAlong[i] + (t - this.taps[i].t) / this.pace("end");
    else x = this.tapAlong[i] + ((t - this.taps[i].t) / (this.taps[i + 1].t - this.taps[i].t)) * (this.tapAlong[i + 1] - this.tapAlong[i]);
    if (x < -EPS || x >= this.along[this.route.length]) return null;
    const at = Math.max(0, Math.min(this.route.length - 1, last(this.along, x + EPS)));
    const m = this.route[at];
    const from = this.score.measureStarts[m];
    // how far into the measure: secondsAt only goes up, so close in on it
    const want = this.score.secondsAt(from) + x - this.along[at];
    let lo = 0;
    let hi = measureLength(this.score, m);
    for (let k = 0; k < 26; k++) {
      const mid = (lo + hi) / 2;
      if (this.score.secondsAt(from + mid) <= want + EPS) lo = mid;
      else hi = mid;
    }
    return { at, beat: lo };
  }

  /** The beat in the score (Score.notes' beats) of a place. */
  beatOf(p: Place): number {
    return this.score.measureStarts[this.route[p.at]] + p.beat;
  }

  /** Every time a measure is played, as places on the route. */
  visits(measure: number): number[] {
    return this.route.flatMap((m, at) => (m === measure ? [at] : []));
  }

  /** The visit to `measure` whose time is nearest `t`. */
  nearestVisit(measure: number, t: number): number | null {
    let best: number | null = null;
    let gap = Infinity;
    for (const at of this.visits(measure)) {
      const d = Math.abs((this.timeOf({ at, beat: 0 }) ?? 0) - t);
      if (d < gap) [best, gap] = [at, d];
    }
    return best;
  }
}

/** The index of the last value in an ascending list that is at most `x`, or -1. */
function last(list: number[], x: number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid] <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/**
 * While tapping along, you tapped `measure` on the score to say where the performer is about to be. Usually that place
 * is further along the route (you lost your place, or chose to skip a few). But if getting there as written would take
 * far longer than the time that has passed, or it is behind, the performer has left the route: a repeat, or a cut.
 */
export function goTo(tl: Timeline, written: number[], next: Place, measure: number, now: number): { route: number[]; next: Place } {
  const prev = tl.taps.filter((x) => comparePlaces(x, next) < 0).at(-1);
  const ahead = tl.route.indexOf(measure, next.at);
  if (ahead >= 0) {
    const asWritten = prev ? (tl.alongAt({ at: ahead, beat: 0 }) - tl.alongAt(prev)) * tl.pace("end") : 0;
    const passed = prev ? now - prev.t : 0;
    const oneOn = tl.alongAt({ at: Math.min(next.at + 1, tl.route.length), beat: 0 }) - tl.alongAt({ at: next.at, beat: 0 });
    if (!prev || asWritten <= 2 * passed + 2 * oneOn * tl.pace("end")) return { route: tl.route, next: { at: ahead, beat: 0 } };
  }
  const at = next.beat > 0 ? next.at + 1 : next.at;
  return { route: detour(tl.route, written, at, measure), next: { at, beat: 0 } };
}
