/**
 * The Library table: its columns, and filtering and sorting the pieces for it. Pure functions over the index, so
 * the screen only draws the rows in view (see ui.ts) and these are tested on their own.
 */
import type { Piece } from "../core/library/model";
import { approvedWord, matching, musicxmlOf, pieceImporting } from "../core/library/model";
import { movementLabel, WORK_KEY, type WorkView } from "../core/library/works";

export type ColumnId =
  | "title" | "catalog_no" | "composer" | "genre" | "year" | "instrumentation" | "level" | "key" | "tags" | "instruments" | "bars" | "editions" | "musicxml" | "played" | "discovered";

export interface Column {
  id: ColumnId;
  label: string;
  width: number; // px
  numeric?: boolean;
  /** The full name, when the label is shortened to fit. */
  long?: string;
}

// Technique ("tags") is left out for now (Daniel, 2026-12-23): it is still searched, filtered and in the piece's window.
export const COLUMNS: Column[] = [
  { id: "title", label: "Title", width: 220 },
  { id: "catalog_no", label: "Opus", width: 110, long: "Opus / catalogue number" },
  { id: "composer", label: "Composer", width: 170 },
  { id: "genre", label: "Genre / era", width: 140 },
  { id: "year", label: "Year", width: 64, numeric: true },
  { id: "instrumentation", label: "Instrumentation", width: 190 },
  { id: "level", label: "Level", width: 140 },
  { id: "key", label: "Key", width: 90 },
  { id: "instruments", label: "Instr.", width: 60, numeric: true, long: "Instruments" },
  { id: "bars", label: "Bars", width: 60, numeric: true },
  { id: "editions", label: "PDFs", width: 56, numeric: true },
  { id: "musicxml", label: "MusicXML", width: 96 },
  { id: "played", label: "Last played", width: 120 },
  { id: "discovered", label: "Imported", width: 196, long: "Date imported" },
];

const dayFormat = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" });
const days = new Map<string, string>(); // ISO time -> "Dec 4, 2026", so scrolling doesn't format the same dates again

/** A library.json time ("2026-12-04T00:17:14Z") as a short local date, or "" if there is none. */
export function shortDate(iso: string | undefined): string {
  if (!iso) return "";
  let s = days.get(iso);
  if (s === undefined) {
    const t = Date.parse(iso);
    s = Number.isNaN(t) ? "" : dayFormat.format(t);
    days.set(iso, s);
  }
  return s;
}

const timeFormat = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** The same with the time of day, for the piece's window. */
export function longDate(iso: string | undefined): string {
  const t = iso ? Date.parse(iso) : Number.NaN;
  return Number.isNaN(t) ? "" : timeFormat.format(t);
}

/** "Yes", "check" (converted automatically, may be wrong), "MuseScore", or "" for none. */
const RANK: Record<string, number> = { Approved: 4, Imported: 4, Yes: 3, check: 2, Rejected: 1 }; // the best file of a piece decides

export function xmlState(p: Piece): string {
  let best = "";
  for (const f of p.files) {
    const x = musicxmlOf(f);
    if (!x) continue;
    if (x.from === "musescore") return "MuseScore";
    const s = x.review === "approved" ? approvedWord(x) : x.review === "rejected" ? "Rejected" : x.quality === "REVIEW" || x.quality === "UNRELIABLE" ? "check" : "Yes";
    if ((RANK[s] ?? 0) > (RANK[best] ?? 0)) best = s;
  }
  return best;
}

/** The part and bar counts of a piece's biggest MusicXML (from library.json, so nothing is parsed). */
export function sizeOf(p: Piece): { instruments?: number; bars?: number } {
  let best: { instruments?: number; bars?: number } = {};
  for (const f of p.files) {
    const x = musicxmlOf(f);
    if (x && (x.bars ?? 0) * 1000 + (x.instruments ?? 0) > (best.bars ?? 0) * 1000 + (best.instruments ?? 0)) best = x;
  }
  return { instruments: best.instruments, bars: best.bars };
}

/** When each piece was last played (ms since 1970), by piece id. */
export type Played = Record<string, number>;

/** The same with each work's row in it: the latest of its movements. */
export function withWorks(played: Played, works: Map<string, WorkView>): Played {
  const out = { ...played };
  for (const v of works.values()) {
    const at = Math.max(...v.movements.map((m) => played[m.id] ?? 0));
    if (at) out[v.piece.id] = at;
  }
  return out;
}

const isoTime = (at: number | undefined): string => (at ? new Date(at).toISOString() : "");

export function cell(p: Piece, id: ColumnId, played: Played = {}): string {
  switch (id) {
    case "played":
      return shortDate(isoTime(played[p.id]));
    case "instruments":
    case "bars":
      return String(sizeOf(p)[id] ?? "");
    case "tags":
      return (p.tags ?? []).join(", ");
    case "editions":
      return String(p.files.filter((f) => f.kind === "pdf").length || "");
    case "musicxml":
      return xmlState(p);
    case "discovered":
      return pieceImporting(p) ? [shortDate(p.discovered), "Importing"].filter(Boolean).join(" · ") : shortDate(p.discovered);
    default:
      return p[id] ?? "";
  }
}

export interface Filters {
  query: string;
  genre: string;
  instrumentation: string;
  level: string;
  tag: string;
  /** "", "yes" (has MusicXML) or "no". */
  musicxml: string;
}

export interface Sort {
  by: ColumnId;
  desc: boolean;
}

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

function num(s: string): number {
  const m = s.match(/\d{3,4}|\d+/);
  return m ? Number(m[0]) : Number.NaN;
}

/** The pieces that pass the search and filters, in their order. */
export function filtered(pieces: Piece[], f: Filters): Piece[] {
  return matching(pieces, f.query, f.tag).filter(
    (p) =>
      (!f.genre || p.genre === f.genre) &&
      (!f.instrumentation || p.instrumentation === f.instrumentation) &&
      (!f.level || p.level === f.level) &&
      (!f.musicxml || (f.musicxml === "yes") === !!xmlState(p)),
  );
}

/** An opus as it sorts: "Op.9", "Op. 9" and "op 9" are the same, whatever the catalog typed. */
const opusKey = (s: string): string => s.replace(/[.\s]+/g, " ").trim();

/** The date columns: their first tap sorts newest first. */
export const DATES: ReadonlySet<ColumnId> = new Set<ColumnId>(["played", "discovered"]);

/** Sorts; empty values always sort last, and ties fall back to composer, then title. */
export function sorted(found: Piece[], sort: Sort, played: Played = {}): Piece[] {
  const col = COLUMNS.find((c) => c.id === sort.by) ?? COLUMNS[0];
  const dir = sort.desc ? -1 : 1;
  // dates sort by their ISO time (which sorts as text), not by how they are shown
  const isDate = DATES.has(col.id);
  const key = (p: Piece): string =>
    col.id === "discovered" ? (p.discovered ?? "") : col.id === "played" ? isoTime(played[p.id]) : col.id === "catalog_no" ? opusKey(cell(p, col.id)) : cell(p, col.id);
  const keyed = found.map((p) => ({ p, v: key(p) }));
  keyed.sort((a, b) => {
    if (!a.v !== !b.v) return a.v ? -1 : 1;
    let c = 0;
    if (isDate) c = a.v < b.v ? -1 : a.v > b.v ? 1 : 0;
    else if (col.numeric) {
      const x = num(a.v);
      const y = num(b.v);
      c = Number.isNaN(x) || Number.isNaN(y) ? collator.compare(a.v, b.v) : x - y;
    } else c = collator.compare(a.v, b.v);
    return c * dir || collator.compare(a.p.composer, b.p.composer) || collator.compare(a.p.title, b.p.title);
  });
  return keyed.map((k) => k.p);
}

/** Filters, then sorts. */
export function rows(pieces: Piece[], f: Filters, sort: Sort, played?: Played): Piece[] {
  return sorted(filtered(pieces, f), sort, played);
}

/** One line of the Library table: a piece, a work (with its movements under it when open), or one of its movements. */
export interface Row {
  p: Piece;
  /** A work's row. */
  work?: WorkView;
  open?: boolean;
  /** A movement's row: its work, and what to call it there ("2. Molto vivace"). */
  of?: WorkView;
  label?: string;
}

export interface RowOptions {
  /** Works opened (true) or closed (false) by hand; otherwise a work opens by itself only when the search found
   * some of its movements but not the work itself. */
  opened?: Map<string, boolean>;
  /** Favorites view: only these piece ids (and "work:<id>" for a whole work). */
  favorites?: Set<string>;
  /** When each piece and work was last played (see withWorks). */
  played?: Played;
}

/**
 * The Library's rows: pieces on their own, and each work as one row sorted among them (by what its movements say),
 * its movements under it in their order when it is open. The search finds movements too: a work whose movements
 * match shows with just those movements open under it.
 */
export function libraryRows(pieces: Piece[], works: Map<string, WorkView>, f: Filters, sort: Sort, o: RowOptions = {}): { rows: Row[]; count: number; total: number } {
  const fav = o.favorites;
  const inWork = new Set<string>();
  for (const v of works.values()) for (const m of v.movements) inWork.add(m.id);
  const hits = new Set(filtered(pieces, f));
  const workHits = new Set(filtered([...works.values()].map((v) => v.piece), f));
  const top: Piece[] = [];
  const shownMovements = new Map<string, Piece[]>();
  let total = 0;
  for (const p of pieces) {
    if (inWork.has(p.id)) continue;
    if (!fav || fav.has(p.id)) total++;
    if (hits.has(p) && (!fav || fav.has(p.id))) top.push(p);
  }
  for (const v of works.values()) {
    const whole = !fav || fav.has(WORK_KEY + v.work.id);
    const ms = v.movements.filter((m) => hits.has(m) && (whole || fav!.has(m.id)));
    if (whole || ms.length) total++;
    const self = whole && workHits.has(v.piece);
    if (!self && !ms.length) continue;
    top.push(v.piece);
    shownMovements.set(v.piece.id, self ? v.movements : ms);
  }
  const byPiece = new Map([...works.values()].map((v) => [v.piece, v]));
  const out: Row[] = [];
  for (const p of sorted(top, sort, o.played)) {
    const v = byPiece.get(p);
    if (!v) {
      out.push({ p });
      continue;
    }
    const ms = shownMovements.get(p.id)!;
    const self = ms === v.movements && (!fav || fav.has(WORK_KEY + v.work.id));
    const open = o.opened?.get(v.work.id) ?? !self;
    out.push({ p, work: v, open });
    if (open) for (const m of ms) out.push({ p: m, of: v, label: movementLabel(v.work, m, v.movements.indexOf(m)) });
  }
  return { rows: out, count: top.length, total };
}

/** The distinct values of a column, for its filter menu, most common first and then alphabetical. */
export function choices(pieces: Piece[], id: "genre" | "instrumentation" | "level"): string[] {
  const n = new Map<string, number>();
  for (const p of pieces) {
    const v = p[id];
    if (v) n.set(v, (n.get(v) ?? 0) + 1);
  }
  return [...n.keys()].sort((a, b) => (id === "level" ? collator.compare(a, b) : n.get(b)! - n.get(a)! || collator.compare(a, b)));
}

/** The piece ids a row ticks in Select mode: a work's row ticks all its movements. */
export const rowIds = (r: Row): string[] => (r.work ? r.work.movements.map((m) => m.id) : [r.p.id]);

/** A row's key, to find it again after the list is drawn anew. */
export const rowKey = (r: Row): string => (r.work ? `work:${r.work.work.id}` : r.p.id);

/** Shift+click in Select mode: the piece ids of every row from one row to another (either way round). */
export function rangeIds(rows: Row[], a: number, b: number): string[] {
  const [from, to] = a <= b ? [a, b] : [b, a];
  return [...new Set(rows.slice(from, to + 1).flatMap(rowIds))];
}
