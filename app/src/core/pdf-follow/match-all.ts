/** Bars and notes together: the bars are matched to the lines of music, checked against the notes the page has there. */
import type { Line, Strip } from "./barlines";
import { matchBars, type Bar, type BarPlace } from "./match";
import { drawLine, type RestSpot } from "./draw-notes";
import { headNear, placeNotes, type Spot, type TapPlace } from "./place-notes";
import type { BarNotes, Onset } from "./score-notes";
import { lineY } from "./staves";

export interface Found {
  places: (BarPlace | null)[];
  notes: BarNotes;
  strips: Strip[]; // one for each line of music
  staves?: Map<number, number[]>; // by line, which of the score's staves its staves are, once its notes were placed
}

export function matchAll(bars: Bar[], notes: BarNotes, lines: Line[], strips: Strip[]): (BarPlace | null)[] {
  return matchBars(bars, lines, (bar, place) => {
    const { spots } = placeNotes(strips[place.line], [{ place, onsets: few(notes.bars[bar] ?? []) }], notes.staves);
    return { found: spots.filter((s) => s.onPage).length, heads: spots.length };
  });
}

/** In a full score, the notes of three staves are enough to know a bar by, and much quicker. */
function few(onsets: Onset[]): Onset[] {
  const count = new Map<number, number>();
  for (const o of onsets) for (const n of o.heads) count.set(n.staff, (count.get(n.staff) ?? 0) + 1);
  if (count.size <= 3) return onsets;
  const busy = new Set([...count].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([staff]) => staff));
  return onsets.map((o) => ({ ...o, heads: o.heads.filter((n) => busy.has(n.staff)) }));
}

/** What to draw on a page. */
export interface PageNotes {
  spots: Spot[];
  rests: RestSpot[]; // where the rests are, to find the one under a tap
  /** All the rest (stems, beams, signs, slurs), as SVG paths in WIDE units across the page: symbols, and lines and curves. */
  signs: string;
  lines: string;
}

/** The notes to draw on a page: those of the bars that are surely placed. */
export function spotsOn(found: Found, page: number): PageNotes {
  const { places, notes, strips } = found;
  const lines = new Map<number, { place: BarPlace; onsets: Onset[]; bar: number }[]>();
  places.forEach((place, i) => {
    if (!place?.sure || place.count > 1 || place.page !== page) return;
    lines.set(place.line, [...(lines.get(place.line) ?? []), { place, onsets: notes.bars[i] ?? [], bar: i }]);
  });
  const out: PageNotes = { spots: [], rests: [], signs: "", lines: "" };
  for (const [line, bars] of lines) {
    const placed = placeNotes(strips[line], bars, notes.staves);
    (found.staves ??= new Map()).set(line, strips[line].staves.map((s, k) => [...placed.staves].find(([, on]) => on === s)?.[0] ?? k));
    const on = places.flatMap((p, i) => (p?.line === line ? [i] : []));
    const drawn = drawLine(strips[line], placed, notes, new Map(bars.map((b) => [b.place, b.bar])), [on[0], on[on.length - 1]]);
    out.spots.push(...placed.spots);
    out.rests.push(...drawn.rests);
    out.signs += drawn.signs;
    out.lines += drawn.lines;
  }
  return out;
}

/** What a tap on a page points at, for adding the note printed there. */
export function tapOn({ strips, staves }: Found, lines: Line[], page: number, x: number, y: number): TapPlace | null {
  let best = -1;
  let near = Infinity;
  strips.forEach((s, i) => {
    if (lines[i].page !== page || !s.staves.length) return;
    const py = y * s.pageH - s.y;
    const [top, bottom] = [lineY(s.staves[0], 0, x * s.w), lineY(s.staves[s.staves.length - 1], 4, x * s.w)];
    const away = Math.max(top - py, py - bottom, 0) / s.pageH;
    if (away < near) [best, near] = [i, away];
  });
  const at = best < 0 ? null : headNear(strips[best], x, y);
  return at && { ...at, staff: staves?.get(best)?.[at.staff] ?? at.staff };
}
