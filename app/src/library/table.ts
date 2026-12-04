/**
 * The Library table: its columns, and filtering and sorting the pieces for it. Pure functions over the index, so
 * the screen only draws the rows in view (see ui.ts) and these are tested on their own.
 */
import type { Piece } from "../core/library/model";
import { matching, musicxmlOf } from "../core/library/model";

export type ColumnId =
  | "title" | "composer" | "genre" | "year" | "instrumentation" | "level" | "key" | "tags" | "instruments" | "bars" | "editions" | "musicxml" | "discovered";

export interface Column {
  id: ColumnId;
  label: string;
  width: number; // px
  numeric?: boolean;
  /** The full name, when the label is shortened to fit. */
  long?: string;
}

export const COLUMNS: Column[] = [
  { id: "title", label: "Title", width: 220 },
  { id: "composer", label: "Composer", width: 170 },
  { id: "genre", label: "Genre / era", width: 140 },
  { id: "year", label: "Year", width: 64, numeric: true },
  { id: "instrumentation", label: "Instrumentation", width: 190 },
  { id: "level", label: "Level", width: 140 },
  { id: "key", label: "Key", width: 90 },
  { id: "tags", label: "Technique", width: 170 },
  { id: "instruments", label: "Instr.", width: 60, numeric: true, long: "Instruments" },
  { id: "bars", label: "Bars", width: 60, numeric: true },
  { id: "editions", label: "PDFs", width: 56, numeric: true },
  { id: "musicxml", label: "MusicXML", width: 96 },
  { id: "discovered", label: "Found", width: 104, long: "Date found" },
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
const RANK: Record<string, number> = { Approved: 4, Yes: 3, check: 2, Rejected: 1 }; // the best file of a piece decides

export function xmlState(p: Piece): string {
  let best = "";
  for (const f of p.files) {
    const x = musicxmlOf(f);
    if (!x) continue;
    if (x.from === "musescore") return "MuseScore";
    const s = x.review === "approved" ? "Approved" : x.review === "rejected" ? "Rejected" : x.quality === "REVIEW" || x.quality === "UNRELIABLE" ? "check" : "Yes";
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

export function cell(p: Piece, id: ColumnId): string {
  switch (id) {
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
      return shortDate(p.discovered);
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

/** Filters, then sorts; empty values always sort last, and ties fall back to composer, then title. */
export function rows(pieces: Piece[], f: Filters, sort: Sort): Piece[] {
  const found = matching(pieces, f.query, f.tag).filter(
    (p) =>
      (!f.genre || p.genre === f.genre) &&
      (!f.instrumentation || p.instrumentation === f.instrumentation) &&
      (!f.level || p.level === f.level) &&
      (!f.musicxml || (f.musicxml === "yes") === !!xmlState(p)),
  );
  const col = COLUMNS.find((c) => c.id === sort.by) ?? COLUMNS[0];
  const dir = sort.desc ? -1 : 1;
  // dates sort by their ISO time (which sorts as text), not by how they are shown
  const keyed = found.map((p) => ({ p, v: col.id === "discovered" ? (p.discovered ?? "") : cell(p, col.id) }));
  keyed.sort((a, b) => {
    if (!a.v !== !b.v) return a.v ? -1 : 1;
    let c = 0;
    if (col.id === "discovered") c = a.v < b.v ? -1 : a.v > b.v ? 1 : 0;
    else if (col.numeric) {
      const x = num(a.v);
      const y = num(b.v);
      c = Number.isNaN(x) || Number.isNaN(y) ? collator.compare(a.v, b.v) : x - y;
    } else c = collator.compare(a.v, b.v);
    return c * dir || collator.compare(a.p.composer, b.p.composer) || collator.compare(a.p.title, b.p.title);
  });
  return keyed.map((k) => k.p);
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
