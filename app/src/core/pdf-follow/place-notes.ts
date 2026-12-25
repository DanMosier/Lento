/**
 * Where a score's notes are on a page of its PDF, to draw them over it. How high a note sits is exact: it follows from
 * the pitch, the clef and the staff's own lines. How far along is looked for: in each bar whose box is known, the notes
 * are moved, in order, to where the page has a note head at that height. A note the page has nothing for stays about
 * where it should be and is marked as missing. Pure functions, run in the worker.
 */
import { lineY, type Staff } from "./staves";
import type { Strip } from "./barlines";
import type { BarPlace } from "./match";
import type { Head, Onset } from "./score-notes";

/** A note head to draw. Fractions of the page's width, and of its height for `y`. */
export interface Spot {
  x: number;
  y: number;
  size: number; // between two staff lines
  hollow: boolean;
  small: boolean;
  onPage: boolean; // the page has a note head there too
  note: number; // which <note> of the file it is, counted from 0
}

/** The same, with what the other signs are drawn from. Counted in the strip's pixels. */
export interface PlacedBar {
  place: BarPlace;
  onsets: { onset: Onset; x: number; heads: { head: Head; x: number; y: number }[] }[];
}

export interface Placed {
  spots: Spot[];
  staves: Map<number, Staff>; // by the score's own count
  bars: PlacedBar[];
}

const SEEN = 0.5; // a head on the page scores more than this
const CLOSE = 0.05; // how much better a line or space next to it must look before the page is taken to have that note instead

/**
 * Which of the score's staves the ones of a line are: usually all of them, but a PDF can be one part of the score, or
 * leave out staves that rest. Gives the few ways it could be; the one with the most notes on the page is right.
 */
function stavings(strip: Strip, onsets: Onset[], staves: number): Map<number, Staff>[] {
  const mine = strip.staves;
  const ways = Array.from({ length: Math.max(0, staves - mine.length) + 1 }, (_, skip) => mine.map((_, k) => skip + k));
  const playing = [...new Set(onsets.flatMap((o) => o.heads.map((n) => n.staff)))].sort((a, b) => a - b);
  if (mine.length < staves && playing.length === mine.length) ways.push(playing);
  return ways.map((way) => new Map(way.map((n, k) => [n, mine[k]])));
}

/** The notes of the bars given, all on one line of music. */
export function placeNotes(strip: Strip, bars: { place: BarPlace; onsets: Onset[] }[], staves: number): Placed {
  let best: (Placed & { score: number }) | null = null;
  for (const way of stavings(strip, bars.flatMap((b) => b.onsets), staves)) {
    const got = bars.map((b) => placeBar(strip, way, b.place, b.onsets));
    const score = got.reduce((n, g) => n + g.score, 0);
    if (!best || score > best.score) best = { score, spots: got.flatMap((g) => g.spots), staves: way, bars: got.flatMap((g) => g.bar ?? []) };
  }
  return best ?? { spots: [], staves: new Map(), bars: [] };
}

function placeBar({ mask, w, h, y: cutAt, pageH }: Strip, staves: Map<number, Staff>, place: BarPlace, onsets: Onset[]): { score: number; spots: Spot[]; bar?: PlacedBar } {
  const on = onsets.map((o) => ({ ...o, heads: o.heads.filter((n) => staves.has(n.staff)) }));
  const sp = [...staves.values()][0]?.space ?? 0;
  const left = Math.round((place.left + place.lead * 0.6) * w + sp * 0.8);
  const right = Math.round(place.right * w - sp * 0.6);
  const n = right - left;
  if (!sp || n < sp) return { score: 0, spots: [] };
  if (!on.some((o) => o.heads.length)) return { score: 0, spots: [], bar: { place, onsets: on.map((onset, k) => ({ onset, x: left + ((k + 0.5) * n) / on.length, heads: [] })) } };
  // where each would be if the bar were evenly engraved
  const start = Math.max(0, (place.left + place.lead) * w + sp * 1.3 - left);
  const total = on.reduce((t, o) => t + o.room, 0);
  let run = 0;
  const guess = on.map((o) => {
    const x = start + ((n - start) * run) / total;
    run += o.room;
    return x;
  });
  const step = Math.max(sp, (n - start) / on.length);
  const y = (o: { staff: number; step: number }, x: number): number => {
    const s = staves.get(o.staff)!;
    return lineY(s, 4, x) - (o.step * (lineY(s, 4, x) - lineY(s, 0, x))) / 8;
  };
  // the best way to give every one a column, left to right
  const back: Int32Array[] = [];
  const looks: Float32Array[] = [];
  let before = new Float32Array(n + 1);
  let gap = 0;
  on.forEach((o, k) => {
    const look = new Float32Array(n + 1);
    const now = new Float32Array(n + 1);
    const from = new Int32Array(n + 1);
    let most = -Infinity;
    let where = -1;
    for (let i = 0; i <= n; i++) {
      for (const head of o.heads) look[i] += headAt(mask, w, h, left + i, y(head, left + i), sp * (o.small ? 0.65 : 1), head.hollow);
      if (o.heads.length) look[i] /= o.heads.length;
      const p = i - gap;
      if (k > 0 && p >= 0 && before[p] > most) [most, where] = [before[p], p];
      const off = (i - guess[k]) / step;
      const carried = k === 0 ? 0 : most;
      now[i] = carried + look[i] - 0.05 * Math.min(4, off * off) - 0.02 * Math.abs(off);
      from[i] = where;
    }
    back.push(from);
    looks.push(look);
    before = now;
    gap = Math.max(1, Math.round(sp * (o.small ? 0.7 : 1)));
  });
  let i = before.reduce((b, v, k) => (v > before[b] ? k : b), 0);
  if (!Number.isFinite(before[i])) return { score: 0, spots: [] }; // more notes than there is room for: not this bar
  const xs: number[] = [];
  for (let k = on.length - 1; k >= 0; k--) {
    xs[k] = i;
    i = back[k][i];
  }
  let score = 0;
  const spots: Spot[] = [];
  const bar: PlacedBar = { place, onsets: [] };
  on.forEach((o, k) => {
    const heads: PlacedBar["onsets"][number]["heads"] = [];
    bar.onsets.push({ onset: o, x: left + xs[k], heads });
    const size = sp * (o.small ? 0.65 : 1);
    for (const head of o.heads) {
      // notes that sound together aren't always quite above each other in print
      let x = left + xs[k];
      let seen = -Infinity;
      for (let d = 0; d <= Math.round(sp * 0.7); d++)
        for (const c of d ? [left + xs[k] - d, left + xs[k] + d] : [left + xs[k]]) {
          const v = headAt(mask, w, h, c, y(head, c), size, head.hollow) - (0.1 * d) / sp;
          if (v > seen + 0.02) [seen, x] = [v, c];
        }
      // as good a little further on: the middle of all that is
      let [sum, count] = [0, 0];
      for (let c = x - Math.round(size * 0.35); c <= x + Math.round(size * 0.35); c++)
        if (headAt(mask, w, h, c, y(head, c), size, head.hollow) > seen - 0.08) [sum, count] = [sum + c, count + 1];
      if (count) x = sum / count;
      const at = y(head, x);
      score += seen;
      // a head one step higher or lower fills much of this one's place too, but looks better there
      const beside = Math.max(...[-0.5, 0.5].map((d) => headAt(mask, w, h, x, at + d * sp, size, head.hollow)));
      spots.push({ x: (x + 0.5) / w, y: (at + 0.5 + cutAt) / pageH, size: sp / w, hollow: head.hollow, small: o.small, onPage: seen >= SEEN && seen > beside - CLOSE, note: head.note });
      heads.push({ head, x, y: at });
    }
  });
  return { score, spots, bar };
}

/** Where a tap on a line of music is: which staff, which step, and whether the page has a note head there. */
export interface TapPlace {
  staff: number; // counted from the top of the line of music, until match-all.ts makes it the score's count
  step: number; // lines and spaces above the bottom line
  x: number; // of the head, or of the tap where there is none; a fraction of the page's width
  size: number; // between two staff lines, likewise
  hollow: boolean;
  onPage: boolean;
}

/** A finger is seldom quite on the note, so the best-looking head close by is taken. */
export function headNear({ mask, w, h, y: cutAt, pageH, staves }: Strip, x: number, y: number): TapPlace | null {
  const [px, py] = [x * w, y * pageH - cutAt];
  const away = (s: Staff) => Math.max(lineY(s, 0, px) - py, py - lineY(s, 4, px), 0);
  const staff = staves.reduce((a, b, k) => (away(b) < away(staves[a]) ? k : a), 0);
  const s = staves[staff];
  if (!s || away(s) > 6 * s.space) return null;
  const row = (step: number, c: number) => lineY(s, 4, c) - (step * (lineY(s, 4, c) - lineY(s, 0, c))) / 8;
  const exact = ((lineY(s, 4, px) - py) * 8) / (lineY(s, 4, px) - lineY(s, 0, px));
  let best = { step: Math.round(exact), x: px, hollow: false, score: SEEN, look: 0 };
  for (let step = Math.ceil(exact - 2.2); step <= exact + 2.2; step++)
    for (let c = Math.round(px - 1.3 * s.space); c <= px + 1.3 * s.space; c++)
      for (const hollow of [false, true]) {
        const look = headAt(mask, w, h, c, row(step, c), s.space, hollow);
        const score = look - 0.08 * Math.abs(step - exact) - (0.12 * Math.abs(c - px)) / s.space;
        if (look >= SEEN && score > best.score - (best.look ? 0 : 0.35)) best = { step, x: c, hollow, score, look };
      }
  return { staff, step: best.step, x: (best.x + 0.5) / w, size: s.space / w, hollow: best.hollow, onPage: best.look > 0 };
}

/** The sample points of a head as steps through the strip's pixels, for one size of head. Worked out once: this is the inner loop. */
interface Stencil {
  rim: Int32Array;
  core: Int32Array;
  out: Int32Array;
}
const NUDGES = [-0.15, 0.1]; // print is seldom quite centered
const PARTS = 4; // on a small staff a fraction of a pixel up or down matters
let stencils = new Map<number, Stencil>();
let stencilsFor = 0; // the width of the pages they were made for
function stencil(w: number, size: number, hollow: boolean, part: number): Stencil {
  if (w !== stencilsFor) [stencils, stencilsFor] = [new Map(), w];
  const key = Math.round(size * 20) * 16 + part * 2 + (hollow ? 1 : 0);
  let s = stencils.get(key);
  if (!s) {
    const steps = (pts: [number, number][]) => Int32Array.from(pts, ([x, y]) => Math.round(y * size + part / PARTS) * w + Math.round(x * size));
    stencils.set(key, (s = { rim: steps(RIM), core: steps(hollow ? CORE : FILLED), out: steps(OUTSIDE) }));
  }
  return s;
}

function share(mask: Uint8Array, at: number, steps: Int32Array): number {
  let n = 0;
  for (let k = 0; k < steps.length; k++) n += mask[at + steps[k]];
  return n / steps.length;
}

/** How much the ink at a point looks like a note head: 1 a clean one, 0 or less nothing of the kind. */
function headAt(mask: Uint8Array, w: number, h: number, cx: number, cy: number, sp: number, hollow: boolean): number {
  const x = Math.round(cx);
  const reach = Math.ceil(sp) + 2;
  if (x < reach || x >= w - reach) return -1;
  let best = -1;
  for (const dy of NUDGES) {
    const fine = Math.round((cy + dy * sp) * PARTS);
    const y = Math.floor(fine / PARTS);
    if (y < reach || y >= h - reach) continue;
    const s = stencil(w, sp, hollow, fine - y * PARTS);
    const at = y * w + x;
    const rim = share(mask, at, s.rim);
    const core = share(mask, at, s.core);
    const out = share(mask, at, s.out);
    best = Math.max(best, hollow ? rim - 0.5 * core - 0.8 * out : 0.35 * rim + 0.65 * core - 0.8 * out);
  }
  return best;
}

// Sample points, in staff spaces from the head's middle: on the edge of a (slightly tilted) head, inside it, and beside it.
const RIM = Array.from({ length: 12 }, (_, k): [number, number] => tilt(0.5 * Math.cos((k * Math.PI) / 6), 0.33 * Math.sin((k * Math.PI) / 6)));
const FILLED: [number, number][] = [[0, 0.24], [0, -0.24], [-0.2, 0.24], [0.2, -0.24], [0.1, 0.24], [-0.1, -0.24]]; // clear of a staff line through its middle
const CORE: [number, number][] = [[0, 0.12], [0, -0.12], [-0.2, 0.12], [0.2, -0.12], [0.2, 0.12], [-0.2, -0.12]];
const OUTSIDE: [number, number][] = [[-0.95, 0.22], [-0.95, -0.22], [0.95, 0.22], [0.95, -0.22], [-0.2, 0.8], [0.2, 0.8], [-0.2, -0.8], [0.2, -0.8]];

function tilt(x: number, y: number): [number, number] {
  return [x, y - 0.25 * x];
}
