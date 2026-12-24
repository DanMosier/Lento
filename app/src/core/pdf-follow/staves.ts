/**
 * Finding the 5-line staves on a picture of a page of sheet music: as long, evenly spaced horizontal lines. Used by the
 * PDF splitter (split/detect.ts) and by playing along on a PDF (core/pdf-follow/). Pure functions, no browser APIs.
 */

export const median = (xs: number[], fallback = 0): number => {
  if (!xs.length) return fallback;
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1];
};

/** A canvas's RGBA pixels as greys (see-through counts as white paper). */
export function toGray(rgba: Uint8ClampedArray, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) {
    const a = rgba[j + 3] / 255;
    out[i] = Math.round(255 - a * (255 - (rgba[j] * 0.299 + rgba[j + 1] * 0.587 + rgba[j + 2] * 0.114)));
  }
  return out;
}

/** The dark pixels of a greyscale picture (0 = black, 255 = white). Scans with a grey background still work. */
export function inkMask(gray: Uint8Array | Uint8ClampedArray, w: number, h: number): Uint8Array {
  const hist = new Uint32Array(256);
  for (let i = 0; i < w * h; i++) hist[gray[i]]++;
  // the paper's colour: the level 90% of pixels are darker than or equal to
  let acc = 0;
  let paper = 255;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= w * h * 0.9) {
      paper = v;
      break;
    }
  }
  const limit = Math.max(60, Math.min(215, paper * 0.82)); // thin staff lines drawn small come out grey
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) mask[i] = gray[i] < limit ? 1 : 0;
  return mask;
}

export interface Staff {
  top: number;
  bottom: number;
  space: number;
  left: number;
  right: number;
  lines: number[]; // the 5 lines' rows, from the strip furthest left (for following them to the edge)
  rightLines: number[];
  /** The five lines wherever they could be read, left to right: a scanned line of music is seldom quite straight. */
  path: { x: number; lines: number[] }[];
}

const STRIPS = 12;

/** The staves on a page, found strip by strip (narrow strips, so a slightly crooked scan still has straight lines).
 * A staff has to show in three strips, so more `strips` find shorter staves. */
export function findStaves(mask: Uint8Array, w: number, h: number, strips = STRIPS): Staff[] {
  const sw = Math.floor(w / strips);
  const maxThick = Math.max(3, Math.round(w / 220));
  type Cand = { strip: number; top: number; bottom: number; space: number; lines: number[] };
  const cands: Cand[] = [];
  const counts = new Uint16Array(h);
  for (let s = 0; s < strips; s++) {
    const x0 = s * sw;
    counts.fill(0);
    for (let y = 0; y < h; y++) {
      let c = 0;
      const row = y * w + x0;
      for (let x = 0; x < sw; x++) c += mask[row + x];
      counts[y] = c;
    }
    const need = sw * 0.72;
    const lines: number[] = [];
    for (let y = 0; y < h; ) {
      if (counts[y] < need) {
        y++;
        continue;
      }
      const a = y;
      while (y < h && counts[y] >= need) y++;
      if (y - a <= maxThick) lines.push((a + y - 1) / 2);
    }
    for (let i = 0; i + 4 < lines.length; ) {
      const g = [lines[i + 1] - lines[i], lines[i + 2] - lines[i + 1], lines[i + 3] - lines[i + 2], lines[i + 4] - lines[i + 3]];
      const avg = (g[0] + g[1] + g[2] + g[3]) / 4;
      if (avg >= 3 && avg <= h * 0.03 && g.every((x) => Math.abs(x - avg) <= Math.max(1.5, avg * 0.25))) {
        cands.push({ strip: s, top: lines[i], bottom: lines[i + 4], space: avg, lines: lines.slice(i, i + 5) });
        i += 5;
      } else i++;
    }
  }
  // the same staff seen in several strips
  cands.sort((a, b) => a.top + a.bottom - b.top - b.bottom);
  const groups: Cand[][] = [];
  for (const c of cands) {
    const g = groups[groups.length - 1];
    const last = g?.[g.length - 1];
    if (last && Math.abs((c.top + c.bottom) / 2 - (last.top + last.bottom) / 2) < 1.5 * c.space) g.push(c);
    else groups.push([c]);
  }
  const staves: Staff[] = [];
  for (const g of groups) {
    if (new Set(g.map((c) => c.strip)).size < 3) continue;
    const leftmost = g.reduce((a, b) => (b.strip < a.strip ? b : a));
    const rightmost = g.reduce((a, b) => (b.strip > a.strip ? b : a));
    const staff: Staff = {
      top: median(g.map((c) => c.top)),
      bottom: median(g.map((c) => c.bottom)),
      space: median(g.map((c) => c.space)),
      left: leftmost.strip * sw,
      right: (rightmost.strip + 1) * sw,
      lines: leftmost.lines,
      rightLines: rightmost.lines,
      path: pathOf(g, sw),
    };
    staff.left = edge(mask, w, h, leftmost.lines, leftmost.strip * sw + sw, -1, staff.left, staff.space);
    staff.right = edge(mask, w, h, rightmost.lines, rightmost.strip * sw, 1, staff.right, staff.space);
    staves.push(staff);
  }
  // ledger lines and beams over a run of high notes can look like a short staff, but two staves are never this close
  return staves.filter((s) => !staves.some((o) => o !== s && o.right - o.left > 1.5 * (s.right - s.left) && s.bottom > o.top - 1.5 * o.space && s.top < o.bottom + 1.5 * o.space));
}

/** A staff's lines strip by strip, without the strips that took a beam or a ledger line for one of them. */
function pathOf(g: { strip: number; top: number; space: number; lines: number[] }[], sw: number): Staff["path"] {
  const all = [...new Map(g.map((c) => [c.strip, c])).values()].sort((a, b) => a.strip - b.strip);
  const kept = all.filter((c, i) => Math.abs(c.top - median(all.slice(Math.max(0, i - 3), i + 4).map((o) => o.top))) <= 0.4 * c.space);
  const use = kept.length > 1 ? kept : all;
  // each row is settled with its neighbours, as a slur or a beam lying along a line moves it a little
  return use.map((c, i) => {
    const near = use.slice(Math.max(0, i - 3), i + 4);
    return { x: (c.strip + 0.5) * sw, lines: c.lines.map((_, k) => median(near.map((o) => o.lines[k]))) };
  });
}

/** The row of a staff's line (0 the top one, 4 the bottom one) at a column. */
export function lineY(s: Staff, i: number, x: number): number {
  const p = s.path;
  let k = 1;
  while (k < p.length - 1 && p[k].x < x) k++;
  const [a, b] = [p[k - 1], p[k]];
  const t = Math.max(0, Math.min(1, (x - a.x) / (b.x - a.x)));
  return a.lines[i] + (b.lines[i] - a.lines[i]) * t;
}

/** Follows a staff's lines from x towards one side of the page, to where they stop. */
function edge(mask: Uint8Array, w: number, h: number, lines: number[], from: number, dir: -1 | 1, fallback: number, space: number): number {
  const covered = (x: number) => {
    let n = 0;
    for (const ly of lines) {
      const y = Math.round(ly);
      for (let dy = -2; dy <= 2; dy++) {
        const yy = y + dy;
        if (yy >= 0 && yy < h && mask[yy * w + x]) {
          n++;
          break;
        }
      }
    }
    return n;
  };
  let last = fallback;
  let miss = 0;
  for (let x = Math.min(w - 1, Math.max(0, from)); x >= 0 && x < w; x += dir) {
    if (covered(x) >= 4) {
      last = x;
      miss = 0;
    } else if (++miss > Math.max(3, space * 0.6)) break; // a short break (a worn line in a scan) is fine; a real end isn't
  }
  return last;
}

/** Whether a vertical line at the left joins two staves into one system. */
export function joined(mask: Uint8Array, w: number, a: Staff, b: Staff): boolean {
  if (Math.abs(a.left - b.left) > 2 * a.space) return false;
  const y0 = Math.ceil(a.bottom) + 1;
  const y1 = Math.floor(b.top) - 1;
  if (y1 <= y0) return true;
  const xFrom = Math.max(0, Math.round(Math.min(a.left, b.left) - a.space * 0.6));
  const xTo = Math.min(w - 1, Math.round(Math.max(a.left, b.left) + a.space * 1.5));
  for (let x = xFrom; x <= xTo; x++) {
    let n = 0;
    for (let y = y0; y <= y1; y++) n += mask[y * w + x] | mask[y * w + Math.min(w - 1, x + 1)];
    if (n >= (y1 - y0 + 1) * 0.9) return true;
  }
  return false;
}
