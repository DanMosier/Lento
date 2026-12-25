/**
 * Everything of a line of music but its staff lines and note heads, to draw over the PDF: stems, flags, beams, dots,
 * rests, accidentals, slurs and ties, and the clef, key and time. What there is comes from the MusicXML. Where the page
 * has the same thing close to where it should be, it is drawn right there, in the same size and slope; where it doesn't,
 * it is drawn where it would normally stand, so the difference shows. Pure functions, run in the worker.
 */
import type { Strip } from "./barlines";
import type { BarPlace } from "./match";
import type { Placed } from "./place-notes";
import { beamPart, type BarNotes, type Chord, type Head, type Signs } from "./score-notes";
import { GLYPHS } from "./glyphs";
import { lineY, median } from "./staves";

/** The drawing's own units across the page. */
export const WIDE = 10000;

/** The middle of a rest, in fractions of the page. */
export interface RestSpot {
  x: number;
  y: number;
  size: number; // between two staff lines, of the page's width
  note: number; // which <note> of the file it is, counted from 0
}

type Point = [x: number, y: number];
/** A chord on the page, in the strip's pixels. */
interface Stemmed {
  chord: Chord;
  heads: { head: Head; x: number; y: number }[];
  size: number; // between staff lines, smaller for grace notes
  up: boolean;
  x: number; // of the stem
  tip: number;
  seen: boolean; // the page has a stem there
}

const HALF_HEAD = 0.58; // of a note head's width, in staff spaces
const UPS = [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.5, 4].flatMap((v) => (v ? [v, -v] : [0])); // where a rest beside another voice can be
const FOUND = 0.45; // a sign the page has scores more than this

export function drawLine(strip: Strip, placed: Placed, notes: BarNotes, barOf: Map<BarPlace, number>, [firstBar, lastBar]: [number, number]): { signs: string; lines: string; rests: RestSpot[] } {
  const { mask, w, h } = strip;
  const sp = [...placed.staves.values()][0]?.space ?? 0;
  const pen = new Pen(WIDE / w, strip.y);
  const rests: RestSpot[] = [];
  const drawn = () => ({ signs: pen.signs, lines: pen.lines, rests });
  if (!sp) return drawn();
  const ink = (x: number, y: number): number => {
    const i = Math.round(x);
    const j = Math.round(y);
    return i < 0 || j < 0 || i >= w || j >= h ? 0 : mask[j * w + i];
  };
  /** The row of a step (0 the bottom line, 8 the top one) of a staff. */
  const row = (staff: number, step: number, x: number): number => {
    const s = placed.staves.get(staff)!;
    return lineY(s, 4, x) - (step * (lineY(s, 4, x) - lineY(s, 0, x))) / 8;
  };

  /** Where the page has a sign: its left edge between `from` and `to`. */
  const look = (name: string, size: number, from: number, to: number, y: (x: number) => number, ups: number[] = [0]): { x: number; y: number } | null => {
    const { inside, around, reach } = samples(name, size, w);
    let best = { x: NaN, y: 0, score: FOUND };
    for (let x = Math.max(reach, Math.round(from)); x <= to && x < w - reach; x++) {
      const base = y(x);
      let last = -1;
      for (const up of ups)
        for (const nudge of [-0.12, 0, 0.12]) {
          const j = Math.round(base - (up + nudge) * size);
          if (j === last || j < reach || j >= h - reach) continue;
          last = j;
          const at = j * w + x;
          let on = 0;
          for (let k = 0; k < inside.length; k++) on += mask[at + inside[k]];
          if (on / inside.length <= best.score) continue;
          let off = 0;
          for (let k = 0; k < around.length; k++) off += mask[at + around[k]];
          const score = on / inside.length - 0.6 * (off / around.length) - 0.03 * Math.abs(up);
          if (score > best.score) best = { x, y: j, score };
        }
    }
    return best.score > FOUND ? best : null;
  };

  /** Draws a sign where the page has it, else at `other`. Gives its left edge. */
  const sign = (name: string, size: number, from: number, to: number, other: number, y: (x: number) => number, ups?: number[]): number => {
    const at = look(name, size, from, to, y, ups) ?? { x: other, y: y(other) };
    pen.glyph(name, at.x, at.y, size);
    return at.x;
  };

  /** Dots after a note or rest that ends at `x`. */
  const dots = (n: number, x: number, rows: number[], size: number): void => {
    let from = x + 0.2 * size;
    let y = rows[0];
    for (let k = 0; k < n; k++) {
      let best = { x: from + 0.35 * size, y, score: 0.5 };
      for (const at of rows)
        for (let c = from; c < from + 1.3 * size; c++) {
          const mid = (ink(c, at) + ink(c - 0.12 * size, at) + ink(c + 0.12 * size, at) + ink(c, at - 0.12 * size) + ink(c, at + 0.12 * size)) / 5;
          const out = (ink(c - 0.42 * size, at) + ink(c + 0.42 * size, at) + ink(c, at - 0.36 * size) + ink(c, at + 0.36 * size)) / 4;
          if (mid - out > best.score) best = { x: c, y: at, score: mid - out };
        }
      y = best.y;
      pen.disc(best.x, y, 0.2 * size);
      from = best.x + 0.3 * size;
    }
  };

  /** How far a stem goes on from a chord, up or down: where its ink ends, or null when there's none. */
  const stemFrom = (heads: Stemmed["heads"], size: number, up: boolean): Point | null => {
    const last = heads.reduce((a, b) => (up === b.y < a.y ? b : a));
    const dir = up ? -1 : 1;
    let far = 0;
    let xs: number[] = [];
    for (let dx = -0.3; dx <= 0.3; dx += 0.5 / size) {
      const x = last.x + (up ? 1 : -1) * (HALF_HEAD - 0.06 + dx * 0.8) * size;
      let n = Math.round(0.3 * size);
      for (let miss = 0; n < 10 * size && miss < 2; n++) miss = ink(x, last.y + dir * n) ? 0 : miss + 1;
      if (n - 2 > far + 2) xs = [];
      if (n - 2 >= far - 2) xs.push(x);
      far = Math.max(far, n - 2);
    }
    return far >= 1.9 * size && far < 9.5 * size ? [median(xs), last.y + dir * far] : null;
  };

  const beams: { from: number; to: number; y: (x: number) => number }[] = []; // the middle of the outer one of each group
  const where = new Map<Head, { at: Stemmed; x: number; y: number }>();
  for (const bar of placed.bars) {
    const chords = new Map<Chord, Stemmed>();
    for (const o of bar.onsets)
      for (const n of o.heads) {
        const size = sp * (o.onset.small ? 0.65 : 1);
        const c = chords.get(n.head.chord) ?? { chord: n.head.chord, heads: [], size, up: true, x: 0, tip: 0, seen: false };
        c.heads.push(n);
        chords.set(n.head.chord, c);
        where.set(n.head, { at: c, x: n.x, y: n.y });
      }

    // stems: as the page has them, else as the file says, else by the usual rule
    for (const c of chords.values()) {
      const { chord, heads, size } = c;
      const mean = heads.reduce((t, n) => t + n.head.step, 0) / heads.length;
      const usual = chord.stem === "up" || chord.stem === "down" ? chord.stem === "up" : mean < 4;
      if (chord.stem !== "none") {
        const [up, down] = [stemFrom(heads, size, true), stemFrom(heads, size, false)];
        c.up = up !== null && down !== null ? usual : up !== null || (down === null && usual);
        c.seen = up !== null || down !== null;
        c.x = (c.up ? up : down)?.[0] ?? stemX(c);
        c.tip = (c.up ? up : down)?.[1] ?? (c.up ? Math.min(...heads.map((n) => n.y)) - 3.5 * size : Math.max(...heads.map((n) => n.y)) + 3.5 * size);
      }
    }
    for (const group of beamed([...chords.values()])) beam(group);
    for (const c of chords.values()) {
      if (c.chord.stem === "none") continue;
      const x = c.x;
      const ys = c.heads.map((n) => n.y);
      pen.line([x, c.up ? Math.max(...ys) - 0.15 * c.size : Math.min(...ys) + 0.15 * c.size], [x, c.tip], 0.13 * c.size);
      if (c.chord.flags && !c.chord.beams.length) pen.glyph(`${c.up ? "up" : "down"}${c.chord.flags}`, x - 0.06 * c.size, c.tip, c.size);
    }

    // accidentals and dots
    for (const { chord, heads, size } of chords.values()) {
      const right = Math.max(...heads.map((n) => n.x)) + HALF_HEAD * size;
      for (const n of heads) {
        const wide = width(n.head.sign) * size;
        if (n.head.sign) sign(n.head.sign, size, n.x - 3.4 * size - wide, n.x - 0.5 * size - wide, n.x - 0.85 * size - wide, () => n.y);
        if (chord.dots) dots(chord.dots, right, n.head.step % 2 ? [n.y] : [n.y - 0.5 * size, n.y + 0.5 * size], size);
      }
    }

    // a clef that changes on the way, smaller than the one at the start of the line
    bar.onsets.forEach((o, i) => {
      const x = Math.min(o.x, ...o.heads.map((n) => n.x)) - 0.7 * sp;
      const before = Math.max(bar.place.left * w - (i ? 0 : 4 * sp), ...bar.onsets.slice(0, i).flatMap((p) => p.heads.map((n) => n.x + 0.6 * sp)));
      for (const c of o.onset.clefs) {
        if ((i === 0 && barOf.get(bar.place) === firstBar) || !c.glyph || !placed.staves.has(c.staff)) continue;
        const wide = width(c.glyph) * sp * 0.7;
        sign(c.glyph, sp * 0.7, Math.max(before, x - 9 * sp), x - wide, i ? x - wide : bar.place.left * w - wide - 0.4 * sp, (q) => row(c.staff, c.step, q));
      }
    });

    // rests, between the notes on either side
    const [l, r] = [(bar.place.left + bar.place.lead) * w, bar.place.right * w];
    let free = (bar.place.left + bar.place.lead * 0.6) * w + 0.3 * sp;
    bar.onsets.forEach((o, i) => {
      const next = bar.onsets.slice(i + 1).find((n) => n.heads.length);
      const until = next ? Math.min(...next.heads.map((n) => n.x)) - 0.6 * sp : r - 0.3 * sp;
      let end = free;
      for (const rest of o.onset.rests) {
        if (!placed.staves.has(rest.staff)) continue;
        const wide = width(rest.glyph) * sp;
        // several parts share the time line, but a rest only keeps clear of its own staff's notes
        const taken = o.heads.filter((n) => n.head.staff === rest.staff).length > 0;
        const base = rest.glyph === "rest1" ? 6 : 4;
        const middle = rest.whole ? (l + r - wide) / 2 : Math.min(Math.max(o.x - wide / 2, free), until - wide);
        const reach = rest.whole ? 3 * sp : Infinity;
        const from = Math.max(rest.whole ? l : free, middle - reach);
        const step = rest.step !== null && taken ? rest.step - (rest.step % 2) + (base - 4) : base;
        const seen = look(rest.glyph, sp, from, Math.min(until - wide, middle + reach), (x) => row(rest.staff, base, x), taken ? UPS : [0, 1, -1]);
        const at = seen?.x ?? middle;
        pen.glyph(rest.glyph, at, seen?.y ?? row(rest.staff, step, middle), sp);
        rests.push({ x: (at + wide / 2) / w, y: (row(rest.staff, 4, at) + strip.y) / strip.pageH, size: sp / w, note: rest.note });
        dots(rest.dots, at + wide, [row(rest.staff, 5, at)], sp);
        end = Math.max(end, at + wide);
      }
      free = Math.max(end, ...o.heads.map((n) => n.x + 0.8 * sp));
    });

    const first = Math.min(r, ...bar.onsets.flatMap((o) => o.heads.map((n) => n.x))) - 0.6 * sp;
    const now = notes.signs[barOf.get(bar.place)!];
    for (const staff of placed.staves.keys()) if (now?.[staff]) front(staff, now[staff], bar.place, first, barOf.get(bar.place) === firstBar);
  }
  for (const arc of notes.arcs) {
    const [from, to] = [where.get(arc.from), where.get(arc.to)];
    const staff = placed.staves.get(arc.from.staff);
    if (!staff || arc.bars[1] < firstBar || arc.bars[0] > lastBar) continue;
    if (from && to) curve(from, to, arc.tie, arc.above);
    // over the end of the line: a half on either one
    else if (from && arc.bars[1] > lastBar) curve(from, staff.right - 0.2 * sp, arc.tie, arc.above);
    else if (to && arc.bars[0] < firstBar) {
      const start = placed.bars[0].place;
      if (barOf.get(start) === firstBar) curve((start.left + start.lead) * w, to, arc.tie, arc.above);
    }
  }
  return drawn();

  /** The clef and key at the start of a line, and a time or key that is given in this bar. */
  function front(staff: number, now: Signs, place: BarPlace, end: number, starts: boolean): void {
    let x = (starts ? placed.staves.get(staff)!.left : place.left * w) + 0.3 * sp;
    const left = x;
    if (starts && now.clef.glyph) {
      const at = sign(now.clef.glyph, sp, x - 0.2 * sp, x + 2.5 * sp, x + 0.3 * sp, (c) => row(staff, now.clef.step, c));
      x = at + width(now.clef.glyph) * sp;
    }
    if ((starts || now.newKey) && now.fifths) {
      const name = now.fifths > 0 ? "sharp" : "flat";
      for (const step of keySteps(now)) {
        const at = sign(name, sp, x, Math.min(end, x + (x < left + sp ? 2.5 : 1.8) * sp), x + 0.3 * sp, (c) => row(staff, step, c));
        x = at + width(name) * sp * 0.8;
      }
    }
    if (!now.time) return;
    const [top, under] = now.time;
    const find = (name: string, step: number, from: number, near: boolean) => sign(name, sp, from, Math.min(end, from + (near ? 0.6 : 3) * sp), from + (near ? 0 : 0.5 * sp), (c) => row(staff, step, c));
    // C and 4/4 mean the same, and files often don't say which is printed
    const same = top === under && (top === "4" ? "common" : top === "2" ? "cut" : "");
    if (same && look(same, sp, x, Math.min(end, x + 3 * sp), (c) => row(staff, 4, c))) return void find(same, 4, x, false);
    if (!under) return void find(top, 4, x, false);
    for (const [text, step] of [[top, 6], [under, 2]] as const) {
      let at = x;
      if (/^\d+$/.test(text)) [...text].forEach((d, i) => (at = find(`t${d}`, step, at, i > 0) + width(`t${d}`) * sp));
    }
  }

  function stemX(c: Stemmed): number {
    const last = c.heads.reduce((a, b) => (c.up === b.y < a.y ? b : a));
    return last.x + (c.up ? 1 : -1) * (HALF_HEAD - 0.06) * c.size;
  }

  /** One beam group: its stems end on one straight line, laid through where the page's stems end. */
  function beam(group: Stemmed[]): void {
    const size = group[0].size;
    const known = group.filter((c) => c.seen);
    const ups = (known.length ? known : group).filter((c) => c.up).length;
    const up = ups * 2 >= (known.length || group.length);
    const tips = known.filter((c) => c.up === up).map((c): Point => [c.x, c.tip]);
    for (const c of group)
      if (c.up !== up || !c.seen) {
        c.up = up;
        c.x = stemX(c);
      }
    const xs = group.map((c) => c.x);
    const into = up ? 1 : -1; // from the outer edge towards the heads
    const usual = group.map((c): Point => [stemX(c), c.heads.reduce((y, n) => (up ? Math.min(y, n.y) : Math.max(y, n.y)), up ? Infinity : -Infinity) + (up ? -3 : 3) * size]);
    // through any two of the ends, or flat through one: a stem that is broken in print, or runs into something, mustn't tilt it
    const mid = (xs[0] + xs[xs.length - 1]) / 2;
    const tries = tips.flatMap(([x, y], i) => [[y, 0], ...tips.slice(i + 1).flatMap(([x2, y2]) => (x2 - x > size ? [[y + ((y2 - y) / (x2 - x)) * (mid - x), (y2 - y) / (x2 - x)]] : []))]);
    let best = { base: tips.length ? median(tips.map(([, y]) => y)) : (up ? Math.min : Math.max)(...usual.map(([, y]) => y)), slope: 0, score: 0.3 };
    const rate = (base: number, slope: number): void => {
      if (Math.abs(slope) > 0.6) return;
      let score = 0;
      const [a, n] = [xs[0], Math.max(8, Math.round((xs[xs.length - 1] - xs[0]) / (0.4 * size)))];
      for (let k = 0; k <= n; k++) {
        const x = a + ((xs[xs.length - 1] - a) * k) / n;
        const y = base + slope * (x - mid);
        score += (ink(x, y + into * 0.12 * size) + ink(x, y + into * 0.25 * size) + ink(x, y + into * 0.38 * size)) / 3 - 0.6 * ink(x, y - into * 0.25 * size) - 0.3 * ink(x, y + into * 0.68 * size);
      }
      if (score / (n + 1) > best.score) best = { base, slope, score: score / (n + 1) };
    };
    for (const [base, slope] of tries) rate(base, slope);
    const near = best;
    if (near.score > 0.3) for (let d = -4; d <= 4; d++) for (let s = -4; s <= 4; s++) rate(near.base + 0.08 * d * size, near.slope + (0.08 * s * size) / Math.max(size, mid - xs[0]));
    const line = (x: number) => best.base + best.slope * (x - mid);
    group.forEach((c, i) => (c.tip = line(xs[i])));
    beams.push({ from: xs[0], to: xs[xs.length - 1], y: (x) => line(x) + into * 0.25 * size });
    const levels = Math.max(...group.map((c) => Math.max(c.chord.beams.length, c.chord.flags)));
    for (let k = 0; k < levels; k++) {
      const off = into * (0.25 + 0.75 * k) * size;
      const bar = (a: number, b: number) => pen.line([a, line(a) + off], [b, line(b) + off], 0.5 * size);
      const given = group.some((c) => c.chord.beams[k]); // many files only give the first beam
      let from: number | null = null;
      group.forEach((c, i) => {
        const what = given ? c.chord.beams[k] : c.chord.flags > k ? beamPart(group[i - 1]?.chord.flags ?? 0, group[i + 1]?.chord.flags ?? 0, k) : "";
        if (what === "begin") from = xs[i];
        else if (what === "end" && from !== null) {
          bar(from - 0.06 * size, xs[i] + 0.06 * size);
          from = null;
        } else if (what === "forward hook") bar(xs[i], xs[i] + 1.1 * size);
        else if (what === "backward hook") bar(xs[i] - 1.1 * size, xs[i]);
      });
    }
  }

  /** A slur or tie between two notes, or a note and the end of the line. Many are tried; the one with most of the page's ink under it stays. */
  function curve(from: { at: Stemmed; x: number; y: number } | number, to: { at: Stemmed; x: number; y: number } | number, tie: boolean, above: boolean | null): void {
    const note = typeof from === "number" ? (to as { at: Stemmed }).at : from.at;
    const end = (e: typeof from, side: number): Point => {
      if (typeof e === "number") return [e, end(e === from ? to : from, side)[1]];
      return [e.x, tie ? e.y : e.at.heads.reduce((y, n) => (side < 0 ? Math.min(y, n.y) : Math.max(y, n.y)), side < 0 ? Infinity : -Infinity)];
    };
    const [x0, x1] = [end(from, 1)[0], end(to, 1)[0]];
    const long = (x1 - x0) / sp;
    if (long < 0.8) return;
    const inset = (e: typeof from) => (typeof e === "number" ? 0 : tie ? Math.min(0.75, long * 0.3) : 0.2);
    type Shape = [dx0: number, dx1: number, dy0: number, dy1: number, high: number, lean: number]; // the last: how far along its handles are, so how flat its top is
    const points = ([dx0, dx1, dy0, dy1, high, lean]: Shape, side: number): [Point, Point, Point, Point] => {
      const a: Point = [x0 + dx0 * sp, end(from, side)[1] + side * dy0 * sp];
      const b: Point = [x1 - dx1 * sp, end(to, side)[1] + side * dy1 * sp];
      const across = b[0] - a[0];
      const lift = (side * high * sp * 4) / 3; // a curve reaches three quarters of the way to its handles
      return [a, [a[0] + across * lean, a[1] + (b[1] - a[1]) * lean + lift], [b[0] - across * lean, b[1] - (b[1] - a[1]) * lean + lift], b];
    };
    const home = placed.staves.get(note.chord.staff)!;
    const near = beams.filter((b) => b.to > x0 && b.from < x1);
    const usual = above === null ? (tie ? !note.up : note.up ? false : true) : above;
    const fine = Math.max(12, Math.min(40, Math.round(long * 2)));
    const fit = (s: Shape, side: number, count = fine): number => {
      const p = points(s, side);
      let [sum, n] = [0, 0];
      for (let k = 1; k < count; k++) {
        const [x, y] = bezier(p, k / count);
        // on a staff line there's always ink
        const line = [0, 1, 2, 3, 4].some((i) => Math.abs(lineY(home, i, x) - y) < 0.16 * sp);
        if (line) continue;
        n++;
        const thick = ink(x, y - 0.27 * sp) + ink(x, y + 0.27 * sp);
        if (near.some((b) => x > b.from && x < b.to && Math.abs(b.y(x) - y) < 0.5 * sp)) continue; // a beam isn't a slur
        sum += 0.5 * ink(x, y) + 0.25 * (ink(x, y - 1) + ink(x, y + 1)) + (ink(x, y - 1) || ink(x, y) || ink(x, y + 1) ? 0.15 : 0) - 0.35 * thick - 0.25 * (ink(x, y - 0.5 * sp) + ink(x, y + 0.5 * sp));
      }
      const far = s[2] + s[3];
      return (n < count * 0.3 ? 0 : sum / n) - 0.012 * far - (tie ? 0.05 * far : 0) + ((side < 0) === usual ? 0.06 : 0);
    };
    const [i0, i1] = [inset(from), inset(to)];
    const steep = Math.abs(end(from, 1)[1] - end(to, 1)[1]) / sp;
    const aways = tie ? [0.2, 0.6, 1] : [0.7, 1.2, 1.8, 2.5, 3.3, 4.1, 4.9, ...[0.6, 0.8, 1].map((v) => v * steep + 0.7).filter((v) => v > 5.3)];
    const highs = tie ? [0.35, 0.6, 0.9, 1.3] : [0.4, 0.7, 1, 1.4, 1.9, 2.6, 3.5].filter((v, i) => i < 2 || v < long * 0.45);
    let best = { side: usual ? -1 : 1, shape: [i0, i1, tie ? 0.5 : 0.9, tie ? 0.5 : 0.9, Math.min(tie ? 0.8 : 1.8, 0.35 + 0.08 * long), 0.25] as Shape, score: -Infinity };
    // up or down a wide step, the end that is further away starts well clear of its note
    if (!tie && steep > 2.5) best.shape[(end(from, 1)[1] - end(to, 1)[1]) * best.side < 0 ? 2 : 3] += 0.5 * steep;
    const plain = best.shape;
    const plainSide = best.side;
    for (const side of [-1, 1])
      for (const dy0 of aways)
        for (const dy1 of aways)
          for (const high of highs)
            for (const lean of [0.18, 0.32]) {
              const shape: Shape = [i0, i1, dy0, dy1, high, lean];
              const score = fit(shape, side, 9); // a rough look first: there are many to try
              if (score > best.score) best = { side, shape, score };
            }
    best.score = fit(best.shape, best.side);
    for (const by of [0.3, 0.15, 0.07])
      for (let again = 0; again < 3; again++)
        for (let k = 0; k < 6; k++)
          for (const d of k === 5 ? [-by / 3, by / 3] : [-by, by]) {
            const shape = best.shape.map((v, i) => (i === k ? v + d : v)) as Shape;
            if (Math.abs(shape[0] - i0) > 1 || Math.abs(shape[1] - i1) > 1 || shape[4] < 0.25 || shape[5] < 0.1 || shape[5] > 0.36) continue;
            const score = fit(shape, best.side);
            if (score > best.score) best = { side: best.side, shape, score };
          }
    if (best.score < FOUND) best = { ...best, side: plainSide, shape: plain };
    pen.crescent(points(best.shape, best.side), 0.13 * sp);
  }
}

/** The chords joined by each beam, in order. */
function beamed(chords: Stemmed[]): Stemmed[][] {
  const out: Stemmed[][] = [];
  const open = new Map<string, Stemmed[]>();
  for (const c of chords) {
    if (!c.chord.beams.length || c.chord.stem === "none") continue;
    const key = `${c.chord.voice}/${c.chord.staff}/${c.size}`; // grace notes have beams of their own
    if (c.chord.beams[0] === "begin" || !open.has(key)) {
      const group: Stemmed[] = [];
      out.push(group);
      open.set(key, group);
    }
    open.get(key)!.push(c);
    if (c.chord.beams[0] === "end") open.delete(key);
  }
  return out;
}

const SHARPS = [8, 5, 9, 6, 3, 7, 4]; // the steps of a key's signs under a treble clef
const FLATS = [4, 7, 3, 6, 2, 5, 1];
function keySteps({ fifths, bottom }: Signs): number[] {
  const down = (((bottom - 30) % 7) + 7) % 7; // how much lower the same letter stands than under a treble clef
  return (fifths > 0 ? SHARPS : FLATS).slice(0, Math.abs(fifths)).map((s) => (down > 3 && s - down < 2 ? s - down + 7 : s - down));
}

const bezier = ([a, b, c, d]: Point[], t: number): Point => {
  const u = 1 - t;
  const at = (i: 0 | 1) => u * u * u * a[i] + 3 * u * u * t * b[i] + 3 * u * t * t * c[i] + t * t * t * d[i];
  return [at(0), at(1)];
};

/** A glyph's outline: commands with their points, in staff spaces, y downwards. */
type Outline = { op: string; at: Point[] }[];
const outlines = new Map<string, Outline>();
function outline(name: string): Outline {
  let o = outlines.get(name);
  if (!o) {
    o = [...(GLYPHS[name] ?? "").matchAll(/([MLCQ])([^MLCQ]*)/g)].map(([, op, text]) => {
      const n = (text.match(/-?\d+/g) ?? []).map((v) => +v / 100);
      return { op, at: Array.from({ length: n.length / 2 }, (_, i): Point => [n[2 * i], -n[2 * i + 1]]) };
    });
    outlines.set(name, o);
  }
  return o;
}

const width = (name: string): number => Math.max(0, ...outline(name).flatMap((c) => c.at.map(([x]) => x)));

/** Points in a glyph and just outside it, as steps through the strip's pixels: what tells whether the page has it somewhere. */
interface Samples {
  inside: Int32Array;
  around: Int32Array;
  reach: number; // how far the furthest is, in rows or columns
}
const sampled = new Map<string, Samples>();
function samples(name: string, size: number, w: number): Samples {
  const key = `${name} ${size.toFixed(1)} ${w}`;
  let s = sampled.get(key);
  if (!s) {
    const rings: Point[][] = [];
    for (const { op, at } of outline(name)) {
      if (op === "M") rings.push([]);
      const ring = rings[rings.length - 1];
      const from = ring[ring.length - 1];
      if (op === "C") for (let k = 1; k <= 4; k++) ring.push(bezier([from, ...at], k / 4));
      else ring.push(at[at.length - 1]);
    }
    const within = (x: number, y: number): boolean => {
      let is = false;
      for (const r of rings)
        for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (r[i][1] > y !== r[j][1] > y && x < ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) is = !is;
      return is;
    };
    const all = rings.flat();
    const [xs, ys] = [all.map((p) => p[0]), all.map((p) => p[1])];
    const GRID = 0.1;
    const [x0, y0] = [Math.min(...xs) - 0.4, Math.min(...ys) - 0.4];
    const cols = Math.ceil((Math.max(...xs) + 0.4 - x0) / GRID);
    const rows = Math.ceil((Math.max(...ys) + 0.4 - y0) / GRID);
    const grid = Array.from({ length: rows }, (_, j) => Array.from({ length: cols }, (_, i) => within(x0 + i * GRID, y0 + j * GRID)));
    const near = (i: number, j: number, r: number): boolean => {
      for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) if (a * a + b * b <= r * r && grid[j + b]?.[i + a]) return true;
      return false;
    };
    const inside: number[] = [];
    const around: number[] = [];
    let reach = 0;
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const [x, y] = [Math.round((x0 + i * GRID) * size), Math.round((y0 + j * GRID) * size)];
        reach = Math.max(reach, Math.abs(x), Math.abs(y));
        if (grid[j][i]) inside.push(y * w + x);
        else if ((i + j) % 2 === 0 && !near(i, j, 2) && near(i, j, 3)) around.push(y * w + x);
      }
    s = { inside: Int32Array.from(new Set(inside)), around: Int32Array.from(new Set(around)), reach: reach + 1 };
    sampled.set(key, s);
  }
  return s;
}

/** Writes SVG paths. `scale` is from the strip's pixels to the drawing's units, `top` the page row the strip starts on. */
class Pen {
  signs = "";
  lines = "";
  constructor(private scale: number, private top: number) {}

  private p = ([x, y]: Point): string => `${Math.round((x + 0.5) * this.scale)} ${Math.round((y + 0.5 + this.top) * this.scale)}`;

  glyph(name: string, x: number, y: number, size: number): void {
    const o = outline(name);
    if (!o.length || !Number.isFinite(x + y)) return;
    this.signs += o.map(({ op, at }) => op + at.map(([dx, dy]) => this.p([x + dx * size, y + dy * size])).join(" ")).join("");
  }

  /** A line with a flat or upright end: a stem or a beam. */
  line(a: Point, b: Point, thick: number): void {
    const [dx, dy] = a[0] === b[0] ? [thick / 2, 0] : [0, thick / 2];
    this.shape([[a[0] - dx, a[1] - dy], [b[0] - dx, b[1] - dy], [b[0] + dx, b[1] + dy], [a[0] + dx, a[1] + dy]], (q) => `M${q.map(this.p).join("L")}Z`);
  }

  disc(x: number, y: number, r: number): void {
    const arc = `A${Math.round(r * this.scale)} ${Math.round(r * this.scale)} 0 0 1 `;
    this.lines += `M${this.p([x - r, y])}${arc}${this.p([x + r, y])}${arc}${this.p([x - r, y])}Z`;
  }

  /** A slur: thin at its ends, `half` as thick again on either side of the middle. */
  crescent([a, b, c, d]: [Point, Point, Point, Point], half: number): void {
    const by = (q: Point, k: number): Point => [q[0], q[1] + k];
    this.shape([a, by(b, half), by(c, half), d, by(c, -half), by(b, -half)], (q) => {
      return `M${this.p(q[0])}C${q.slice(1, 4).map(this.p).join(" ")}C${[q[4], q[5], q[0]].map(this.p).join(" ")}Z`;
    });
  }

  /** All shapes turn the same way round, so that where two overlap neither cuts a hole in the other. */
  private shape(q: Point[], write: (q: Point[]) => string): void {
    const turn = q.reduce((t, [x, y], i) => t + x * q[(i + 1) % q.length][1] - q[(i + 1) % q.length][0] * y, 0);
    this.lines += write(turn < 0 ? [q[0], ...q.slice(1).reverse()] : q);
  }
}
