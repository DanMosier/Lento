/**
 * Checking the details of pieces already in the library, as the app sees it: the PC's details-check.json (what IMSLP
 * or MusicBrainz said about each piece), the pieces' details now (library.json), and the request that asks the PC
 * to lock a piece with the details Daniel approved, unlock it, or check it again. Pure functions, tested on their
 * own; Import › PDF review (import/details-ui.ts) and the Library piece window's Edit (library/edit.ts) draw them.
 *
 * Locked pieces (locked=yes in catalog.csv, `locked` in library.json) are never checked again until unlocked, so an
 * edit made after approving is never undone by a later check.
 */
import type { Piece } from "./model";

export const CHECK_FILE = "details-check.json";
export const ANSWERS_FILE = "_details.json";

export const FIELDS = ["title", "composer", "catalog_no", "key", "year", "genre", "instrumentation"] as const;
export type Field = (typeof FIELDS)[number];
/** youtube: Edit's recording link, sent as "" to take it off (see core/library/youtube.ts). */
export type Details = Partial<Record<EditField | "youtube", string>>;

/** What Library › piece › Edit shows: the checked fields and the level (the PC writes these, nothing else). */
export const EDIT_FIELDS = ["composer", "title", "catalog_no", "key", "year", "genre", "instrumentation", "level"] as const;
export type EditField = (typeof EDIT_FIELDS)[number];

export const LABELS: Record<EditField, string> = {
  title: "Title",
  composer: "Composer",
  catalog_no: "Opus / catalogue no.",
  key: "Key",
  year: "Year",
  genre: "Style",
  instrumentation: "Instruments",
  level: "Level",
};

/** One piece's last check, as the PC saved it. */
export interface Check {
  at: string;
  /** The piece's details when it was checked. */
  was?: Details;
  /** What was found; missing when nothing was. */
  found?: Details;
  source?: "IMSLP" | "MusicBrainz" | string;
  page?: string;
  url?: string;
  score?: number;
  sure?: boolean;
  /** What was found says nothing the piece doesn't already. */
  same?: boolean;
}

export interface CheckFile {
  at?: string;
  /** Pieces that can be checked (not locked), and how many have been. */
  total?: number;
  checked?: number;
  locked?: number;
  pieces: Record<string, Check>;
}

export type Show = "review" | "same" | "none" | "locked";

export function parseChecks(text: string): CheckFile {
  const data = JSON.parse(text) as Partial<CheckFile>;
  return { ...data, pieces: data && typeof data.pieces === "object" && data.pieces ? data.pieces : {} };
}

/** The piece's details now, the fields the check knows about. */
export function current(p: Piece, fields: readonly EditField[] = FIELDS): Details {
  const out: Details = {};
  for (const f of fields) {
    const v = (p as unknown as Record<string, unknown>)[f];
    if (typeof v === "string" && v.trim()) out[f] = v.trim();
  }
  return out;
}

/** The fields where what was found differs from the piece now, in FIELDS order. */
export function changes(p: Piece, c: Check | undefined): { field: Field; now: string; found: string }[] {
  if (!c?.found) return [];
  const now = current(p);
  const out: { field: Field; now: string; found: string }[] = [];
  for (const f of FIELDS) {
    const found = c.found[f]?.trim();
    if (found && found !== (now[f] ?? "")) out.push({ field: f, now: now[f] ?? "", found });
  }
  return out;
}

/** What a locally sent request does to a piece until the PC has done it. */
export interface Sent {
  id: string;
  step: Step;
  sent: number;
  details?: Details;
}

/** Which tab a piece is on: locked; checked with something new; checked with nothing new; or not found. Pieces not
 * checked yet (and exercises, which aren't) are on none of them. */
export function tabOf(p: Piece, c: Check | undefined, sent?: Sent): Show | null {
  if (sent) return sent.step === "unlock" || sent.step === "recheck" ? null : "locked";
  if (p.locked) return "locked";
  if (!c) return null;
  if (!c.found) return "none";
  return changes(p, c).length ? "review" : "same";
}

export interface Lists {
  review: Piece[];
  same: Piece[];
  none: Piece[];
  locked: Piece[];
}

/** Every piece sorted into its tab (sure matches first on To review, then by title). */
export function sortOut(pieces: Piece[], checks: CheckFile, sent: Record<string, Sent> = {}): Lists {
  const out: Lists = { review: [], same: [], none: [], locked: [] };
  for (const p of pieces) {
    const t = tabOf(p, checks.pieces[p.id], sent[p.id]);
    if (t) out[t].push(p);
  }
  const byTitle = (a: Piece, b: Piece) => a.title.localeCompare(b.title);
  out.review.sort((a, b) => Number(!!checks.pieces[b.id]?.sure) - Number(!!checks.pieces[a.id]?.sure) || byTitle(a, b));
  out.same.sort(byTitle);
  out.none.sort(byTitle);
  out.locked.sort(byTitle);
  return out;
}

const fold = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

/** Pieces whose id, title, composer or found title has every word of the search. */
export function search(pieces: Piece[], checks: CheckFile, query: string): Piece[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return pieces;
  return pieces.filter((p) => {
    const hay = fold(`${p.id} ${p.title} ${p.composer} ${checks.pieces[p.id]?.found?.title ?? ""}`);
    return words.every((w) => hay.includes(w));
  });
}

/** How far the PC's first run has got, in a sentence. */
export function progress(checks: CheckFile | null, secondsPerPiece = 5): string {
  if (!checks || checks.total == null) return "Your PC hasn't started checking yet. It does this by itself while it's on and idle.";
  const total = checks.total;
  const done = Math.min(checks.checked ?? Object.keys(checks.pieces).length, total);
  const left = total - done;
  if (!left) return `Your PC has checked all ${total.toLocaleString()} pieces. New and unlocked pieces are checked as they come.`;
  const hours = (left * secondsPerPiece) / 3600;
  const eta = hours >= 1.5 ? `about ${Math.round(hours)} hours` : `about ${Math.max(1, Math.round(hours * 60))} min`;
  return `Your PC has checked ${done.toLocaleString()} of ${total.toLocaleString()} pieces (${eta} of PC time to go, while it's on and idle).`;
}

export type Step = "lock" | "unlock" | "recheck" | "save" | "lookup";

export interface DetailsRequest {
  id: string;
  made: string;
  step: Step;
  /** By piece id: the details to write (lock, save), or {} (keep what it has, unlock, check again). */
  pieces: Record<string, Details>;
}

export function newRequest(step: Step, pieces: Record<string, Details>, now = new Date()): DetailsRequest {
  const id = `${now.toISOString().replace(/[-:.TZ]/g, "")}-${Math.random().toString(36).slice(2, 7)}`;
  return { id, made: now.toISOString(), step, pieces };
}

export const requestFile = (r: DetailsRequest): string => `details__${r.id}.json`;

/** The details to lock a piece with when its suggestion is taken as it is: what was found, over what it has. */
export function suggested(p: Piece, c: Check | undefined): Details {
  return { ...current(p), ...(c?.found ?? {}) };
}

/** Only the fields that differ from the piece now (what a lock or save has to write). */
export function toWrite(p: Piece, d: Details, fields: readonly EditField[] = FIELDS): Details {
  const now = current(p, fields);
  const out: Details = {};
  for (const f of fields) {
    const v = d[f]?.trim();
    if (v && v !== (now[f] ?? "")) out[f] = v;
  }
  return out;
}

/** What the PC answered (requests/_details.json). */
export interface Answers {
  recent?: { id: string; step?: string; ok: boolean; message?: string; problems?: string[]; at?: string; results?: Record<string, Check> }[];
}

/** Drops sent requests the PC has answered, or that library.json already shows done. Returns what is left and the
 * answers that came in. */
export function settle(sent: Record<string, Sent>, answers: Answers | null, pieces: Piece[]): { left: Record<string, Sent>; answered: NonNullable<Answers["recent"]> } {
  const done = new Map((answers?.recent ?? []).map((a) => [a.id, a]));
  const byId = new Map(pieces.map((p) => [p.id, p]));
  const left: Record<string, Sent> = {};
  const answered = new Map<string, NonNullable<Answers["recent"]>[number]>();
  for (const [pid, s] of Object.entries(sent)) {
    const a = done.get(s.id);
    if (a) {
      answered.set(a.id, a);
      continue;
    }
    const p = byId.get(pid);
    if (s.step === "lock" && p?.locked && Object.entries(s.details ?? {}).every(([f, v]) => (f === "youtube" ? (p.youtube ?? "") : current(p, EDIT_FIELDS)[f as EditField]) === v)) continue;
    if (s.step === "unlock" && p && !p.locked) continue;
    if (s.step === "lookup") continue; // the Library's Edit waits for its own lookups
    left[pid] = s;
  }
  return { left, answered: [...answered.values()] };
}

/** A piece's scores to look at: each PDF with the MusicXML beside it, then MusicXML without a PDF. */
export function scoreFiles(p: Piece): { label: string; pdf?: string; musicxml?: string }[] {
  const out: { label: string; pdf?: string; musicxml?: string }[] = [];
  for (const f of p.files) {
    const label = f.edition || f.variant || f.name;
    if (f.kind === "pdf") out.push({ label, pdf: f.name, musicxml: f.musicxml });
    else if (f.kind === "musicxml") out.push({ label, musicxml: f.name });
  }
  return out;
}
