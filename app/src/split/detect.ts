/**
 * Finding where pieces start in a PDF of sheet music, from pictures of its pages. No AI service and no network: it
 * looks for the things an engraver puts at the start of a piece, the same way you would flicking through the book.
 *
 *  - the lines of music (systems): 5-line staves, found as long, evenly spaced horizontal lines;
 *  - a first line that is indented (most engraved music indents the first system of a piece or movement);
 *  - a title block: lines of text in a wider gap than usual above a system, or pushed down from the top of a page;
 *  - large text (a title) or a tempo word (Allegro, Prelude...) in the PDF's own text, when it has any;
 *  - a final barline (thin-thick) at the end of the line before.
 *
 * Each page is measured on its own (`analyzePage`, run in a worker, see detect.worker.ts), then the whole book is
 * compared at once (`suggestCuts`): a gap only counts as wide, or a line as indented, compared with the rest of the book.
 * Pure functions with no browser APIs, so they're tested in Node (test/split-detect.test.ts).
 */
import type { Cut } from "./plan";

/** A bit of the PDF's own text (none in a scan), placed as fractions of the page: y is the top of the text. */
export interface TextBit {
  str: string;
  x: number;
  y: number;
  size: number; // the text's height, as a fraction of the page's height
}

/** A line of music: one staff, or several joined by a barline at the left (cello and piano). Fractions of the page. */
export interface System {
  top: number;
  bottom: number;
  left: number;
  right: number;
  staves: number;
  space: number; // the distance between two staff lines
  finalBar: boolean; // ends with a thin-thick double barline
}

/** The space above a system: from the system before (or the top of the page) down to it. */
export interface Gap {
  top: number;
  bottom: number;
  cut: number; // where a cut between the two would go: the middle of the clearest blank band
  header: number; // how much ink sits in it that belongs to neither system (a title, a composer), in staff spaces
  tall: number; // the tallest such block (large title text), in staff spaces
  titles: { str: string; size: number }[]; // the largest of the PDF's text in it, largest first
  tempo: boolean; // a tempo or movement word sits in it
}

export interface PageLayout {
  systems: System[];
  gaps: Gap[]; // gaps[i] is the space above systems[i]
  ink: boolean; // anything printed at all (a title page with no music still has ink)
  textSize: number; // the median height of its text, 0 when it has none
}

const TEMPO =
  /^(allegr|andant|adagi|larg|lent|moderat|prest|vivac|grave|tempo\b|menuet|minuet|pr[ée]lud|allemand|courant|sarabande|gigue|gavott|bourr|air\b|aria\b|rondo|scherz|th[eè]me|variat|sonat|[ée]tude|study|suite|no\.?\s*\d|nr\.?\s*\d|op\.\s*\d|bwv|[ivx]+\.\s)/i;

const median = (xs: number[], fallback = 0): number => {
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

interface Staff {
  top: number;
  bottom: number;
  space: number;
  left: number;
  right: number;
  lines: number[]; // the 5 lines' rows, from the strip furthest left (for following them to the edge)
  rightLines: number[];
}

const STRIPS = 12;

/** The staves on a page, found strip by strip (narrow strips, so a slightly crooked scan still has straight lines). */
function findStaves(mask: Uint8Array, w: number, h: number): Staff[] {
  const sw = Math.floor(w / STRIPS);
  const maxThick = Math.max(3, Math.round(w / 220));
  type Cand = { strip: number; top: number; bottom: number; space: number; lines: number[] };
  const cands: Cand[] = [];
  const counts = new Uint16Array(h);
  for (let s = 0; s < STRIPS; s++) {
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
    const strips = new Set(g.map((c) => c.strip));
    if (strips.size < 3) continue;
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
    };
    staff.left = edge(mask, w, h, leftmost.lines, leftmost.strip * sw + sw, -1, staff.left, staff.space);
    staff.right = edge(mask, w, h, rightmost.lines, rightmost.strip * sw, 1, staff.right, staff.space);
    staves.push(staff);
  }
  return staves;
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
function joined(mask: Uint8Array, w: number, a: Staff, b: Staff): boolean {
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

/** A thin-thick double barline at the right end of a staff (and not a repeat sign, which has dots before it). */
function endsWithFinalBar(mask: Uint8Array, w: number, s: Staff): boolean {
  const y0 = Math.round(s.top);
  const y1 = Math.round(s.bottom);
  const full = (x: number) => {
    let n = 0;
    for (let y = y0; y <= y1; y++) n += mask[y * w + x];
    return n >= (y1 - y0 + 1) * 0.9;
  };
  const runs: [number, number][] = []; // [from, to] columns, right to left
  const stop = Math.max(0, Math.round(s.right - 3 * s.space));
  for (let x = Math.min(w - 1, Math.round(s.right + 2)); x >= stop; x--) {
    if (!full(x)) continue;
    const to = x;
    while (x - 1 >= stop && full(x - 1)) x--;
    runs.push([x, to]);
  }
  if (runs.length < 2) return false;
  const [thick, thin] = runs;
  const thickW = thick[1] - thick[0] + 1;
  const thinW = thin[1] - thin[0] + 1;
  if (thickW < Math.max(2, s.space * 0.3) || thinW >= thickW || thick[0] - thin[1] > 2 * s.space) return false;
  // repeat dots: ink in the two middle spaces just before the thin line
  const dot = (yMid: number) => {
    let n = 0;
    const r = Math.max(1, Math.round(s.space * 0.25));
    for (let y = Math.round(yMid) - r; y <= Math.round(yMid) + r; y++)
      for (let x = Math.max(0, Math.round(thin[0] - 1.2 * s.space)); x < thin[0] - 1; x++) n += mask[y * w + x];
    return n >= 2;
  };
  return !(dot(s.top + 1.5 * s.space) && dot(s.top + 2.5 * s.space));
}

/** Measures one page: its systems, the gaps above them, and the text in those gaps. */
export function analyzePage(gray: Uint8Array | Uint8ClampedArray, w: number, h: number, text: TextBit[] = []): PageLayout {
  const mask = inkMask(gray, w, h);
  let inkCount = 0;
  for (let i = 0; i < mask.length; i++) inkCount += mask[i];
  const textSize = median(text.map((t) => t.size));
  const ink = inkCount > w * h * 0.0005 || text.length > 0;
  const staves = findStaves(mask, w, h);
  if (!staves.length) return { systems: [], gaps: [], ink, textSize };

  // staves joined by a barline make one system
  const groups: Staff[][] = [[staves[0]]];
  for (let i = 1; i < staves.length; i++) {
    const g = groups[groups.length - 1];
    if (joined(mask, w, g[g.length - 1], staves[i])) g.push(staves[i]);
    else groups.push([staves[i]]);
  }

  // ink per row across the printed width, for the gaps
  const rowInk = new Uint16Array(h);
  const x0 = Math.round(w * 0.04);
  const x1 = Math.round(w * 0.96);
  for (let y = 0; y < h; y++) {
    let c = 0;
    const row = y * w;
    for (let x = x0; x < x1; x++) c += mask[row + x];
    rowInk[y] = c;
  }

  const systems: System[] = [];
  const gaps: Gap[] = [];
  groups.forEach((g, i) => {
    const space = median(g.map((s) => s.space));
    const top = g[0].top;
    const bottom = g[g.length - 1].bottom;
    systems.push({
      top: top / h,
      bottom: bottom / h,
      left: Math.min(...g.map((s) => s.left)) / w,
      right: Math.max(...g.map((s) => s.right)) / w,
      staves: g.length,
      space: space / h,
      finalBar: endsWithFinalBar(mask, w, g[0]),
    });
    const prevBottom = i ? groups[i - 1][groups[i - 1].length - 1].bottom : 0;
    gaps.push(measureGap(rowInk, prevBottom, top, space, i === 0, h, text));
  });
  return { systems, gaps, ink, textSize };
}

/** The ink between two systems: what hangs off each of them, what's in between (a title), and where to cut. */
function measureGap(rowInk: Uint16Array, from: number, to: number, space: number, pageTop: boolean, h: number, text: TextBit[]): Gap {
  const a = Math.ceil(from) + 1;
  const b = Math.floor(to) - 1;
  const blocks: [number, number][] = [];
  const closeUp = Math.max(1, space * 0.3);
  for (let y = a; y <= b; y++) {
    if (rowInk[y] < 2) continue;
    const start = y;
    let end = y;
    for (let k = y + 1; k <= b; k++) {
      if (rowInk[k] >= 2) end = k;
      else if (k - end > closeUp) break;
    }
    blocks.push([start, end]);
    y = end;
  }
  // ink just under the system above (low notes, dynamics) or just over this one (high notes, a tempo mark) is theirs
  const own = blocks.filter(([s, e]) => !(!pageTop && s - from < 2.5 * space) && !(to - e < 3 * space));
  const header = own.reduce((t, [s, e]) => t + (e - s + 1), 0) / space;
  const tall = own.reduce((t, [s, e]) => Math.max(t, (e - s + 1) / space), 0);

  let cut = 0;
  if (!pageTop) {
    // the longest blank band above the title (the block nearest the music), so a "da capo" under the line before
    // stays with its piece
    const limit = own.length ? own[own.length - 1][0] : b;
    let best: [number, number] = [a, a];
    let y = a;
    while (y <= limit) {
      if (rowInk[y] > 1) {
        y++;
        continue;
      }
      const s = y;
      while (y <= limit && rowInk[y] <= 1) y++;
      if (y - s > best[1] - best[0]) best = [s, y];
    }
    cut = best[1] > best[0] ? (best[0] + best[1]) / 2 : (from + to) / 2;
  }

  const inGap = text.filter((t) => t.y * h > from + (pageTop ? 0 : space) && t.y * h < to && t.str.trim());
  const titles = inGap
    .filter((t) => /\p{L}{2}/u.test(t.str))
    .sort((p, q) => q.size - p.size)
    .slice(0, 3)
    .map((t) => ({ str: t.str.trim(), size: t.size }));
  return {
    top: from / h,
    bottom: to / h,
    cut: cut / h,
    header,
    tall,
    titles,
    tempo: inGap.some((t) => TEMPO.test(t.str.trim())),
  };
}

/** Where a cut by hand at `y` should go: the blank band between two lines of music nearest to it, if one is close. */
export function snapCut(layout: PageLayout | undefined, y: number): number {
  if (!layout?.systems.length) return y;
  if (y <= 0.03) return 0;
  const options = layout.gaps.slice(1).map((g) => g.cut);
  // inside a system: move to the nearer edge's gap
  let best = y;
  let dist = 0.06;
  for (const c of options) {
    if (Math.abs(c - y) < dist) {
      dist = Math.abs(c - y);
      best = c;
    }
  }
  if (best === y) {
    const sys = layout.systems.find((s) => y >= s.top && y <= s.bottom);
    if (sys) {
      const i = layout.systems.indexOf(sys);
      const above = i ? layout.gaps[i].cut : 0;
      const below = layout.gaps[i + 1]?.cut ?? Math.min(1, sys.bottom + (sys.bottom - sys.top) * 0.4);
      best = y - sys.top < sys.bottom - y ? above : below;
    }
  }
  return best;
}

export interface Suggestion extends Cut {
  score: number;
}

/**
 * Where pieces start in the whole book. Each line of music gets points for the signs of a new piece; three or more
 * makes a suggestion. Page layouts left out (not measured) are skipped.
 */
export function suggestCuts(layouts: (PageLayout | undefined)[]): Suggestion[] {
  const all = layouts.flatMap((l) => l?.systems ?? []);
  if (!all.length) return [];
  // the usual left edge of a line of music with this many staves (a cello part and its piano score differ)
  const leftFor = (n: number) => median(all.filter((s) => s.staves === n).map((s) => s.left));
  const pct = (xs: number[], q: number) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length ? s[Math.floor((s.length - 1) * q)] : 0;
  };
  // the top of an ordinary page (a running title, a page number): the least ink any page has above its music
  const tops = layouts.flatMap((l) => (l?.gaps.length ? [l.gaps[0]] : []));
  const topHeader = pct(tops.map((g) => g.header), 0.1);
  const topTall = pct(tops.map((g) => g.tall), 0.1);
  const between = layouts.flatMap((l) => (l ? l.systems.slice(1).map((s, i) => s.top - l.systems[i].bottom) : []));
  const gap = median(between, 0.05);
  const textSize = median(layouts.flatMap((l) => (l?.textSize ? [l.textSize] : [])));

  const out: Suggestion[] = [];
  let before: System | undefined; // the line of music before this one, maybe on an earlier page
  layouts.forEach((l, p) => {
    if (!l) {
      before = undefined;
      return;
    }
    // a lone staff in a cello-and-piano page (the piano resting) isn't a line of its own
    const staves = median(l.systems.map((s) => s.staves));
    const mates = l.systems.filter((s) => s.staves >= staves);
    l.systems.forEach((sys, i) => {
      const g = l.gaps[i];
      const why: string[] = [];
      let score = 0;
      // indented compared with the other full lines on the page (or the book, when it's the only one)
      const others = mates.filter((s) => s !== sys).map((s) => s.left);
      const usual = others.length ? median(others) : leftFor(sys.staves);
      if (sys.staves >= staves && sys.left - usual > 0.022) {
        score += 2;
        why.push("first line indented");
      }
      // a title block: never enough on its own (every page of a part may say "Violoncello" at the top)
      let header = 0;
      if (i === 0) {
        const extra = g.header - topHeader;
        if (extra >= 1.5) header = extra >= 3.5 || g.tall - topTall >= 1 ? 2 : 1;
      } else if (sys.top - l.systems[i - 1].bottom > gap * 1.4 + sys.space && g.header >= 1) {
        header = g.header >= 3 || g.tall >= 1.8 ? 2 : 1;
      }
      if (header) {
        score += header;
        why.push(i === 0 ? "title at the top" : "title between the lines");
      }
      const big = g.titles.find((t) => textSize > 0 && t.size >= textSize * 1.35);
      if (big) {
        score += 1;
        if (!header) why.push("large text above");
      }
      if (g.tempo) {
        score += 1;
        why.push("tempo or movement name");
      }
      if (before?.finalBar) {
        score += 1;
        why.push("final barline before it");
      }
      before = sys;
      if (p === 0 && i === 0) return; // the first piece starts there anyway
      if (score >= 3) out.push({ page: p + 1, y: i === 0 ? 0 : g.cut, score, why: why.join(", "), ...(big ? { title: big.str } : {}) });
    });
  });

  // a page with no music (a title page) belongs to the piece that starts on the next page
  for (const s of out) {
    if (s.y !== 0) continue;
    const prev = layouts[s.page - 2];
    if (prev && !prev.systems.length && prev.ink && !out.some((o) => o.page === s.page - 1)) {
      s.page -= 1;
      s.why = `${s.why}, title page before it`;
    }
  }
  return out;
}
