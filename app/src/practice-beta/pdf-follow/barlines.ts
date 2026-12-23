/**
 * Finding the lines of music on a page, and the upright strokes in each that could be barlines, from a picture of the
 * page. A stroke is only a suspect here: note stems look much like barlines, so each gets a `doubt` (0 = surely a
 * barline) and match.ts settles it with what the MusicXML says should be there. Pure functions, run in a worker
 * (follow.worker.ts) and tested in Node.
 */
import { findStaves, inkMask, joined, lineY, type Staff } from "./staves";

export interface Stroke {
  x: number; // fraction of the page's width
  doubt: number;
}

/** One line of music: a staff, or several joined at the left. Fractions of the page. */
export interface Line {
  page: number; // from 1
  top: number;
  bottom: number;
  left: number;
  right: number;
  staves: number;
  space: number; // between two staff lines, as a fraction of the page's WIDTH (to compare with x distances)
  strokes: Stroke[];
}

const MAX_DOUBT = 5; // more than this can't be a barline

/** A line of music cut out of its page, to look at its notes later without keeping whole pages. */
export interface Strip {
  mask: Uint8Array;
  w: number;
  h: number;
  y: number; // where it was cut from
  pageH: number;
  staves: Staff[]; // with their rows counted from the strip's top
}

export const pageLines = (gray: Uint8Array | Uint8ClampedArray, w: number, h: number, page: number): Line[] => readPage(gray, w, h, page).map((r) => r.line);

export function readPage(gray: Uint8Array | Uint8ClampedArray, w: number, h: number, page: number): { line: Line; strip: Strip }[] {
  const mask = inkMask(gray, w, h);
  const staves = findStaves(mask, w, h, 24); // a piece's last line can be a bar long
  if (!staves.length) return [];
  const groups: Staff[][] = [[staves[0]]];
  for (const s of staves.slice(1)) {
    const g = groups[groups.length - 1];
    if (joined(mask, w, g[g.length - 1], s) || joinedRight(mask, w, g[g.length - 1], s)) g.push(s);
    else groups.push([s]);
  }
  return groups.map((g) => {
    const space = g[0].space;
    const lists = g.map((s) => strokesOn(mask, w, h, s, g.length > 1));
    // A barline crosses every staff of its line (that is printed there: some scores leave out staves that rest). A note
    // head on one staff can sit against a barline, so the clearest staff counts; a stem is seldom on them all.
    const strokes: Stroke[] = [];
    for (const a of lists.flat().sort((p, q) => p.x - q.x)) {
      if (strokes.length && a.x - strokes[strokes.length - 1].x < space * 0.8) continue;
      let { x, doubt } = a;
      const everywhere = g.every((s, k) => {
        if (a.x < s.left - space || a.x > s.right + space) return true;
        const near = lists[k].filter((o) => Math.abs(o.x - a.x) < space * 0.8).sort((p, q) => p.doubt - q.doubt)[0];
        if (!near) return false;
        x = Math.max(x, near.x);
        doubt = Math.min(doubt, near.doubt);
        return true;
      });
      if (everywhere) strokes.push({ x, doubt });
    }
    const line: Line = {
      page,
      top: g[0].top / h,
      bottom: g[g.length - 1].bottom / h,
      left: Math.min(...g.map((s) => s.left)) / w,
      right: Math.max(...g.map((s) => s.right)) / w,
      staves: g.length,
      space: space / w,
      strokes: strokes.map((s) => ({ x: s.x / w, doubt: Math.round(s.doubt * 100) / 100 })),
    };
    return { line, strip: cut(mask, w, h, g) };
  });
}

/** With room above and below for notes well off the staff. */
function cut(mask: Uint8Array, w: number, h: number, g: Staff[]): Strip {
  const y = Math.max(0, Math.floor(g[0].top - 9 * g[0].space));
  const end = Math.min(h, Math.ceil(g[g.length - 1].bottom + 9 * g[0].space));
  const up = (l: number): number => l - y;
  const staves = g.map((s) => ({ ...s, top: up(s.top), bottom: up(s.bottom), lines: s.lines.map(up), rightLines: s.rightLines.map(up), path: s.path.map((p) => ({ x: p.x, lines: p.lines.map(up) })) }));
  return { mask: mask.slice(y * w, end * w), w, h: end - y, y, pageH: h, staves };
}

/** Whether a barline at the right-hand end runs on from one staff to the next (for staves that start at different places). */
function joinedRight(mask: Uint8Array, w: number, a: Staff, b: Staff): boolean {
  if (Math.abs(a.right - b.right) > a.space) return false;
  const y0 = Math.ceil(a.bottom) + 1;
  const y1 = Math.floor(b.top) - 1;
  for (let x = Math.max(0, Math.round(Math.min(a.right, b.right) - a.space)); x <= Math.min(w - 1, Math.max(a.right, b.right) + 2); x++) {
    let ink = 0;
    for (let y = y0; y <= y1; y++) ink += mask[y * w + x];
    if (ink >= (y1 - y0 + 1) * 0.95) return true;
  }
  return false;
}

/** The upright strokes from the top line to the bottom line of one staff, left to right, in pixels. */
function strokesOn(mask: Uint8Array, w: number, h: number, s: Staff, several: boolean): Stroke[] {
  const sp = s.space;
  const at = (x: number, y: number): number => (x >= 0 && x < w && y >= 0 && y < h ? mask[y * w + x] : 0);
  const reach = Math.max(1, Math.round(sp * 0.12)); // a barline on a crooked scan leans a little
  const wide = (x: number, y: number): number => {
    for (let d = -reach; d <= reach; d++) if (at(x + d, y)) return 1;
    return 0;
  };
  const found: Stroke[] = [];
  /** Settles a run of columns that are inked from the top line to the bottom one. */
  const judge = (from: number, to: number, cover: number) => {
    const x = Math.round((from + to) / 2);
    const y0 = Math.round(lineY(s, 0, x));
    const y1 = Math.round(lineY(s, 4, x));
    let doubt = cover >= 0.97 ? 0 : (0.97 - cover) * 12;
    // a stem or beam goes on past the staff; a lone staff's barline stops at its lines
    if (!several) {
      const r = Math.max(3, Math.round(sp * 0.9));
      let over = 0;
      let under = 0;
      for (let k = 2 + reach; k <= r + reach; k++) {
        over += wide(x, y0 - k);
        under += wide(x, y1 + k);
      }
      const past = Math.max(over, under) / r;
      if (past > 0.5) doubt += 2 * past;
    }
    // columns count as inked `reach` pixels either side of the ink, so the stroke itself is that much narrower
    doubt += headBeside(at, from + reach, to - reach, y0, y1, sp) * (x > s.right - sp * 1.5 ? 0.3 : 3);
    if (doubt < 1.5 && touched(at, from + reach, to - reach, y0, y1, sp, (i) => lineY(s, i, x))) doubt += 1.5;
    if (doubt <= MAX_DOUBT) found.push({ x, doubt });
  };
  let from = -1;
  let cover = 0;
  const end = Math.min(w - 1, Math.round(s.right) + reach + 1);
  for (let x = Math.round(s.left + sp * 2); x <= end + 1; x++) {
    let c = 0;
    if (x <= end) {
      const y0 = Math.round(lineY(s, 0, x));
      const y1 = Math.round(lineY(s, 4, x));
      for (let y = y0; y <= y1; y++) c += wide(x, y);
      c /= y1 - y0 + 1;
    }
    if (c >= 0.86) {
      if (from < 0) [from, cover] = [x, 0];
      cover = Math.max(cover, c);
    } else if (from >= 0) {
      if (x - from < sp * 1.6 + 2 * reach) judge(from, x - 1, cover); // wider is a block of ink, not a line
      from = -1;
    }
  }
  // a double or final barline is one barline: keep the right-hand stroke, as sure as the surer one
  const out: Stroke[] = [];
  for (const f of found) {
    const last = out[out.length - 1];
    if (last && f.x - last.x < 1.15 * sp && last.doubt < 0.6 && f.doubt < 0.6) out[out.length - 1] = f;
    else out.push(f);
  }
  return out;
}

/** How much it looks like a note head touches the stroke (columns x0 to x1), on or near the staff: 0 (no) to 1. */
function headBeside(at: (x: number, y: number) => number, x0: number, x1: number, y0: number, y1: number, sp: number): number {
  const width = Math.max(3, Math.round(sp * 0.75));
  const half = Math.max(1, Math.round(sp * 0.28));
  let most = 0;
  for (let q = -2; q <= 10; q++) {
    const yc = Math.round(y0 + (q * (y1 - y0)) / 8);
    for (const [edge, d] of [[x0, -1], [x1, 1]]) {
      let ink = 0;
      for (let k = 2; k < 2 + width; k++) for (let y = yc - half; y <= yc + half; y++) ink += at(edge + d * k, y);
      most = Math.max(most, ink / (width * (2 * half + 1)));
    }
  }
  return Math.max(0, Math.min(1, (most - 0.7) / 0.2)); // an accidental beside a barline is partly hollow
}

/** Is something other than the staff lines grown onto the stroke, such as a half note's hollow head? */
function touched(at: (x: number, y: number) => number, x0: number, x1: number, y0: number, y1: number, sp: number, row: (i: number) => number): boolean {
  const lines = [0, 1, 2, 3, 4].map(row);
  const thick = Math.max(1.5, sp * 0.18);
  for (const [edge, d] of [[x0, -1], [x1, 1]]) {
    let run = 0;
    for (let y = Math.round(y0 - sp * 0.6); y <= y1 + sp * 0.6; y++) {
      if (lines.some((l) => Math.abs(y - l) <= thick)) continue; // says nothing either way
      run = at(edge + 2 * d, y) && at(edge + 3 * d, y) ? run + 1 : 0;
      if (run >= Math.max(2, sp * 0.25)) return true;
    }
  }
  return false;
}
