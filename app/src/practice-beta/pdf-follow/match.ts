/**
 * Matching the MusicXML's bars to the lines of music on the PDF's pages. Neither side can be trusted alone: a scan has
 * stems that look like barlines, and a converted score can lack a bar or have one too many. So the whole piece is
 * matched at once, looking for the cheapest reading in which every line of music holds a run of bars, its strokes
 * fall where bars of that many notes would end, and as little as possible is left over (dynamic programming, line by
 * line, and stroke by stroke inside each line). Where a line's best reading is still poor, its bars are marked unsure, and
 * the player shows the line instead of a bar.
 */
import type { Line } from "./barlines";

/** What the MusicXML says about one bar. */
export interface Bar {
  weight: number; // how much room its notes need, in no particular unit
  rest: boolean; // a whole bar's rest: several in a row are often printed as one bar with a number
  newLine: boolean; // the file says a new line of music starts here
}

/** Where one bar of the MusicXML is on the PDF. Fractions of the page. */
export interface BarPlace {
  page: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** False: only the line of music is known, so left and right are the whole line's. */
  sure: boolean;
  /** Which line of music, counted from the start of the PDF. */
  line: number;
  /** The first bar of a printed multi-bar rest, and how many bars it stands for (1 for an ordinary bar). */
  first: number;
  count: number;
  /** How much of the box's left side is the clef and key at the start of a line, before any music. */
  lead: number;
}

/** How many of a bar's note heads the page has, and how many there are. */
export interface Seen {
  found: number;
  heads: number;
}

const LEAD = 6; // staff spaces a clef and key take at the start of a line
const SKIP_LINE = 5; // a line of music with nothing of the score on it (another piece, an example)
const LOST_BAR = 1.6; // a bar of the score that is nowhere on the PDF
const JOINED = 2.6; // two bars of the score with no barline between them on the PDF
const NOT_HINTED = 0.5; // a line starting where the file says none does
const WRONG_NOTES = 4; // a bar whose notes the page doesn't have, where the match puts it
const BEAM = 14; // readings this much worse than the best so far are dropped

interface Seg {
  from: number;
  count: number;
  left: number;
  right: number;
  joined: boolean;
  /** How far the strokes go against it: likely barlines passed over, and an unlikely one it ends on. */
  against: number;
}
interface Reading {
  cost: number;
  segs: Seg[];
}

/** What the notes said against bars put in certain boxes of a line: by `boxKey`. */
type Wrong = Map<string, number>;
const boxKey = (bar: number, left: number, right: number): string => `${bar} ${left} ${right}`;

/** Readings of one line that start at bar `i`, by the bar after its last one. */
function readLine(l: Line, bars: Bar[], i: number, unit: number, wrong: Wrong | undefined): Map<number, Reading> {
  const sp = l.space;
  // where a bar may begin or end: the line's two ends and every stroke
  const xs = [l.left];
  const doubt = [0];
  for (const s of l.strokes) {
    if (s.x < l.left + 2 * sp || s.x > l.right - 0.7 * sp) continue;
    xs.push(s.x);
    doubt.push(s.doubt);
  }
  xs.push(l.right);
  doubt.push(0);
  const n = xs.length;
  // leaving out strokes a..b-1 (exclusive of both ends): the surer each is, the dearer
  const drop = [0];
  for (let k = 0; k < n; k++) drop.push(drop[k] + (k === 0 || k === n - 1 ? 0 : Math.max(0, 2.4 - doubt[k] * 1.1)));
  const between = (a: number, b: number): number => drop[b] - drop[a + 1];

  type Cell = { cost: number; prev: [number, number] | null; seg: Seg | null };
  const cells: Map<number, Cell>[] = Array.from({ length: n }, () => new Map());
  cells[0].set(i, { cost: 0, prev: null, seg: null });
  // a repeat sign or the like right after the clef: the music starts there
  for (let k = 1; k < n - 1 && xs[k] - l.left < 12 * sp; k++) if (doubt[k] < 1) cells[k].set(i, { cost: 0.4 + between(0, k), prev: null, seg: null });

  const fit = (px: number, weight: number, first: boolean): number => {
    const room = Math.max(sp, px - (first ? LEAD * sp : 0));
    // lines are stretched to the margin, some more than others, so only a clear misfit counts
    const r = Math.abs(Math.log(room / (weight * unit)));
    return 0.15 * r + Math.min(5, 3 * Math.max(0, r - 0.4) ** 2);
  };
  for (let k = 0; k < n - 1; k++) {
    for (const [bar, cell] of cells[k]) {
      const first = cell.prev === null && k === 0;
      for (let m = k + 1; m < n; m++) {
        const px = xs[m] - xs[k];
        if (px < 1.5 * sp) continue;
        const skipped = between(k, m);
        if (skipped > 9) break;
        const against = skipped + doubt[m] * 0.8;
        const base = cell.cost + against;
        const put = (count: number, cost: number, joined = false) => {
          const to = bar + count;
          if (to > bars.length) return;
          const old = cells[m].get(to);
          if (!old || cost < old.cost) cells[m].set(to, { cost, prev: [k, bar], seg: { from: bar, count, left: xs[k], right: xs[m], joined, against } });
        };
        if (bar < bars.length) {
          put(1, base + fit(px, bars[bar].weight, first) + (wrong?.get(boxKey(bar, xs[k], xs[m])) ?? 0));
          if (bars[bar].rest) {
            for (let c = 2; bar + c <= bars.length && bars[bar + c - 1].rest; c++) {
              // stopping short of the run's end is possible (a rehearsal letter splits it) but less likely
              const whole = bar + c === bars.length || !bars[bar + c].rest;
              put(c, base + (whole ? 0.1 : 0.7) + fit(px, 3, first) * 0.5);
            }
          } else if (bar + 1 < bars.length) put(2, base + JOINED + fit(px, bars[bar].weight + bars[bar + 1].weight, first), true);
        }
      }
    }
  }
  // the key or time of the next line can be printed after the last barline
  const last = n - 1;
  for (let k = 1; k < last; k++) {
    if (l.right - xs[k] > 7 * sp || doubt[k] > 1) continue;
    for (const [bar, cell] of cells[k]) {
      if (bar === i) continue;
      const cost = cell.cost + between(k, last) + 0.35;
      const old = cells[last].get(bar);
      if (!old || cost < old.cost) cells[last].set(bar, { cost, prev: [k, bar], seg: null });
    }
  }
  const out = new Map<number, Reading>();
  for (const [to, end] of cells[last]) {
    if (to === i) continue;
    const segs: Seg[] = [];
    let cell: Cell | undefined = end;
    while (cell) {
      if (cell.seg) segs.unshift(cell.seg);
      cell = cell.prev ? cells[cell.prev[0]].get(cell.prev[1]) : undefined;
    }
    out.set(to, { cost: end.cost, segs });
  }
  return out;
}

/**
 * Where each bar is, or null for one that isn't on the PDF. Empty when the PDF and the score don't seem to be the same music
 * (or the PDF has no staves that can be seen).
 *
 * `check` says how many of a bar's notes the page has in a box. Bars of even length can fit the barlines just as well one
 * bar on, and only the notes tell: where they are wrong, the match is made again with that held against it.
 */
export function matchBars(bars: Bar[], lines: Line[], check?: (bar: number, place: BarPlace) => Seen): (BarPlace | null)[] {
  if (!bars.length || !lines.length) return [];
  // a lone staff among fuller ones (the piano resting) still counts; tiny lines of a preface don't
  const width = (l: Line) => l.right - l.left - LEAD * l.space;
  const room = lines.reduce((n, l) => n + Math.max(0, width(l)), 0);
  const printed = bars.reduce((n, b, k) => n + (b.rest && k > 0 && bars[k - 1].rest ? 0 : b.weight), 0);
  let unit = room / Math.max(1, printed);
  const hinted = bars.filter((b) => b.newLine).length >= lines.length * 0.5;

  type State = { cost: number; from: number; reading: Reading | null };
  let table: Map<number, State>[] = [];
  const wrong: Wrong[] = [];
  const kept = new Map<string, Map<number, Reading>>(); // a line's readings stay good until something new is known of it
  const readings = (line: number, bar: number): Map<number, Reading> => {
    const key = `${line} ${bar} ${unit} ${wrong[line]?.size ?? 0}`;
    let r = kept.get(key);
    if (!r) kept.set(key, (r = readLine(lines[line], bars, bar, unit, wrong[line])));
    return r;
  };
  let least = Infinity; // what the last run's best match costs
  const run = (): number => {
    table = [new Map([[0, { cost: 0, from: -1, reading: null }]])];
    lines.forEach((l, s) => {
      const now = table[s];
      const next = new Map<number, State>();
      const best = Math.min(...[...now.values()].map((v) => v.cost));
      const put = (bar: number, st: State) => {
        const old = next.get(bar);
        if (!old || st.cost < old.cost) next.set(bar, st);
      };
      for (const [bar, st] of now) {
        if (st.cost > best + BEAM) continue;
        put(bar, { cost: st.cost + SKIP_LINE, from: bar, reading: null });
        if (bar >= bars.length) continue;
        const hint = hinted && bar > 0 && !bars[bar].newLine ? NOT_HINTED : 0;
        for (const [to, r] of readings(s, bar)) put(to, { cost: st.cost + hint + r.cost, from: bar, reading: r });
      }
      table.push(next);
    });
    let end = 0;
    least = Infinity;
    for (const [bar, st] of table[lines.length]) {
      const cost = st.cost + (bars.length - bar) * LOST_BAR;
      if (cost < least) [least, end] = [cost, bar];
    }
    return end;
  };

  const trace = (end: number): { line: number; reading: Reading }[] => {
    const out: { line: number; reading: Reading }[] = [];
    let bar = end;
    for (let s = lines.length; s > 0; s--) {
      const st = table[s].get(bar)!;
      if (st.reading) out.unshift({ line: s - 1, reading: st.reading });
      bar = st.from;
    }
    return out;
  };

  let found = trace(run());
  // Lines of another piece in the same PDF throw off how wide a note is, so measure it on the lines that matched.
  const used = found.reduce((n, f) => n + Math.max(0, width(lines[f.line])), 0);
  const held = found.reduce((n, f) => n + f.reading.segs.reduce((m, g) => m + (g.count > 1 && !g.joined ? 3 : bars.slice(g.from, g.from + g.count).reduce((q, b) => q + b.weight, 0)), 0), 0);
  if (held > 0 && Math.abs(Math.log(used / held / unit)) > 0.12) {
    unit = used / held;
    found = trace(run());
  }

  const placeOf = (line: number, g: Seg, k: number, one: boolean): BarPlace => {
    const l = lines[line];
    return { page: l.page, top: l.top, bottom: l.bottom, left: one ? g.left : l.left, right: one ? g.right : l.right, sure: one, line, first: one ? g.from : k, count: one ? g.count : 1, lead: one && g.left === l.left ? Math.min(LEAD * l.space, (g.right - g.left) * 0.4) : 0 };
  };

  const looked = new Map<string, Seen>();
  if (check) {
    const look = (line: number, g: Seg, bar: number): { seen: Seen; cost: number; isNew: boolean } => {
      const box = boxKey(bar, g.left, g.right);
      let seen = looked.get(`${line} ${box}`);
      const isNew = !seen;
      if (!seen) looked.set(`${line} ${box}`, (seen = check(bar, placeOf(line, { ...g, from: bar, count: 1 }, bar, true))));
      const cost = seen.heads ? WRONG_NOTES * Math.min(1, seen.heads / 4) * Math.max(0, 0.75 - seen.found / seen.heads) : 0;
      if (isNew && cost > 0) (wrong[line] ??= new Map()).set(box, cost);
      return { seen, cost: isNew ? cost : 0, isNew };
    };
    let best = { cost: Infinity, found };
    for (let turn = 0; turn < 10; turn++) {
      if (turn) found = trace(run());
      let cost = least;
      let news = false;
      for (const { line, reading } of found)
        for (const g of reading.segs) {
          if (g.count > 1) continue;
          const got = look(line, g, g.from);
          cost += got.cost;
          news ||= got.isNew;
          // not this bar: see at once whether one next to it fits better
          if (got.cost > 0.5) for (const d of [-2, -1, 1, 2]) if (bars[g.from + d]) look(line, g, g.from + d);
        }
      if (cost < best.cost) best = { cost, found };
      if (!news) break;
    }
    found = best.found;
  }
  /** The share of a line's notes that are on the page, or null when there are too few to say. */
  const share = (f: { line: number; reading: Reading }): number | null => {
    const s = f.reading.segs.flatMap((g) => looked.get(`${f.line} ${boxKey(g.from, g.left, g.right)}`) ?? []);
    const heads = s.reduce((n, x) => n + x.heads, 0);
    return heads < 6 ? null : s.reduce((n, x) => n + x.found, 0) / heads;
  };
  const shares = found.flatMap((f) => share(f) ?? []).sort((a, b) => a - b);
  const usual = shares[shares.length >> 1] ?? 0;

  const out: (BarPlace | null)[] = bars.map(() => null);
  let good = 0;
  for (const { line, reading } of found) {
    const against = reading.segs.reduce((m, g) => m + g.against + (g.joined ? 1 : 0), 0);
    const notes = share({ line, reading });
    // the notes settle it either way; in a file whose notes are wrong all through, they say nothing
    const sure = notes !== null && notes >= 0.85 ? true : notes !== null && usual >= 0.7 && notes < 0.6 ? false : against <= 0.5 + 0.35 * reading.segs.length && reading.cost <= 3 + reading.segs.length;
    if (sure) good++;
    for (const g of reading.segs)
      for (let k = g.from; k < g.from + g.count; k++) out[k] = placeOf(line, g, k, sure && !g.joined);
  }
  return good * 4 < found.length || !found.length ? [] : out;
}
