/** The library.json index (written by `lento-library build` on the desktop) and searching it. */

export interface LibraryFile {
  name: string;
  kind: "pdf" | "musicxml";
  variant: string;
  edition?: string;
  source?: string;
  pages?: number;
  /** For a PDF: the MusicXML of the same name beside it, if there is one. */
  musicxml?: string;
  /** That MusicXML's (or this MusicXML's) part count and bar count, counted on the PC. */
  instruments?: number;
  bars?: number;
  /** Lento_ConvertPDF's rating of that MusicXML. */
  quality?: "OK" | "REVIEW" | "UNRELIABLE" | string;
  /** What the converter found or repaired in it, in a sentence or two (only when it was flagged). */
  quality_note?: string;
  /** "musescore": the MusicXML and PDF were exported from a MuseScore file, so the notes are exact. */
  from?: "musescore" | string;
  /** For a PDF: drawn from its MusicXML on the PC ("musescore", "verovio", or "earlier" for exercise PDFs made before
   * this was recorded), so it isn't a scan: not graded, split or converted (lento_library/make_pdfs.py). */
  rendered?: "musescore" | "verovio" | "earlier" | string;
  /** Checked against the PDF in Convert PDF's Review window (saved as <score>.review.json). */
  review?: "approved" | "rejected" | string;
  /** For a PDF with no MusicXML: conversion already asked for. */
  requested?: boolean;
  /** For a PDF with no MusicXML: the last conversion on the PC failed. */
  convert_failed?: boolean;
  /** Why it failed, when the PC said. */
  convert_error?: string;
  /** When the library first found this file, UTC ("2026-12-04T00:17:14Z"); older files: when they arrived in Drive. */
  discovered?: string;
  /** For a PDF: when the library first found its MusicXML (usually when it was converted). */
  musicxml_discovered?: string;
  /** For a PDF: the PC's check before conversion (lento_library/scan_check.py): how good the scan is. */
  scan?: "good" | "check" | "poor" | string;
  /** How likely it is to convert well, 0-100. */
  likely?: number;
  /** Why, in a line ("62% likely to convert well: small print on pages 1, 2; crooked scan on page 3"). */
  scan_note?: string;
  /** Instruments the PDF's own words name. */
  scan_instruments?: string[];
  /** For a PDF: approved in Import › PDF review (<pdf stem>.import.json beside it). */
  pdf_review?: "approved" | string;
  /** Which copy to convert, chosen in PDF review: "original" turns the converter's cleanup off. */
  pdf_use?: "original" | "cleaned" | string;
  /** For a PDF: "Crop score area" is set (<pdf stem>.crop.json beside it): what the converter reads, in words
   * ("pages 2-3 of 6 (part of page 2)"). The PDF itself isn't changed. */
  crop?: string;
  /** For a PDF: the PC has read it for signs of several pieces (the split scan). */
  split_checked?: boolean;
  /** How many pieces it seems to hold, when two or more. */
  split_pieces?: number;
  /** A cleaned copy of a poor scan was made for PDF review (in _cleaned/<piece>/<pdf>): what was done, or "" when it
   * needed nothing. Missing: not looked at yet. */
  cleaned?: string;
  /** Who made the MusicXML (for a PDF: the one beside it): "lento" (with `engine`), "flat", "musescore",
   * "soundslice" or "added" (put in the library by hand). */
  made_by?: "lento" | "flat" | "musescore" | "soundslice" | "added" | string;
  /** The engine that read it, when Lento did: homr, legato, audiveris. */
  engine?: string;
}

/** requests/_restart.json: the app asks the PC's watcher to restart itself (lento_library/watch.py restart_asked). */
export const PC_RESTART = "_restart.json";
/** requests/_pause.json: {paused, asked}. While paused the PC starts no conversion (lento_library/queue_control.py). */
export const PC_PAUSE = "_pause.json";
/** requests/_cancel_<time>.json: {pdfs, asked}. The PC removes those requests and stops one converting now. */
export const cancelFileName = (when = new Date()): string => `_cancel_${when.toISOString().replace(/[-:.]/g, "")}.json`;

/** requests/_rebuild.json: the app asks the PC's watcher to rebuild library.json now (lento_library/watch.py rebuild_asked). */
export const PC_REBUILD = "_rebuild.json";

/**
 * The folder in the library folder that holds Lento's own files (library.json, requests/, _cleaned/...), so the
 * library folder shows only the music. The PC makes it and moves them (lento_library/app_data.py).
 */
export const APP_DATA = "Lento App Data";
/** Folders that live in it; pieces/, inbox/ and Practice log/ stay in the library folder. */
export const APP_FOLDERS = ["requests", "_cleaned", "corrections", "Deleted (recoverable)", "Originals (pre-split)", "Lento Example Pieces"];
/** In requests/: tells the PC that this app reads Lento App Data, so it may move the files there. */
export const APP_DATA_READY = "_app_data.json";

/**
 * requests/_live_index.json: which Drive file holds the library.json the PC uploads itself once signed in
 * (lento_library/drive_index.py). The app reads whichever library file is newer.
 */
export const LIVE_POINTER = "_live_index.json";

/** requests/_live_status.json: which Drive file holds the status the PC uploads itself (lento_library/drive_status.py). */
export const LIVE_STATUS_POINTER = "_live_status.json";

/** requests/_status.json, written by `lento-library watch` on the PC. */
export interface PcStatus {
  /** A step that doesn't change the state, running now ("updating library.json: asked from the app"). */
  updating?: string;
  pc: string;
  state: "idle" | "converting" | "exporting" | "checking" | "stopped" | string;
  /** While checking earlier conversions: [scores checked so far, scores in all]. */
  checked?: [number, number];
  heartbeat: string;
  interval_s: number;
  /** Seconds between heartbeats while idle ("ready, waiting for work"); watchers from the heartbeat update on: 10. */
  beat_s?: number;
  /** PDF names still to come in this batch, in the order they will convert. */
  queue: string[];
  current: string | null;
  /** error: why a failed one failed (homr's reason), when the converter said. */
  results: { pdf: string; ok: boolean; at: string; seconds?: number; error?: string; cancelled?: boolean }[];
  /** Present while conversions are paused from the app's Queue: since when, and how many PDFs wait. */
  paused?: { since: string; waiting: number };
  musescore?: boolean; // false when MuseScore files are waiting but MuseScore isn't installed on the PC
  /** Version 2 and later: the PDFs converting now, since when, and how far the batch has got. */
  current_files?: string[];
  started?: string;
  batch?: { total: number; done: number; started: string };
  /** The page homr is on in the PDF converting now (watcher with page progress). */
  page?: { pdf: string; page: number; pages: number };
  /** Recent seconds per converted PDF (median), for time estimates. */
  avg_s?: number | null;
  /** Which OMR engines the PC has installed (watchers from the engine-order update on), e.g. { homr: true, legato: false }. */
  engines?: Record<string, boolean>;
  /** What homr gets wrong in your corrections, and the fixes learned from them (lento_library/corrections.py). */
  homr_learning?: HomrLearning;
  /** The engine reading the PDF converting now, once it has started (e.g. "flat"). */
  engine?: { pdf: string; engine: string };
  /** Present while Flat is out of credits and skipped (lento_library/flat_state.py). */
  flat?: FlatFlag;
  /** Watchers from the live job view on: when the state or job last changed, and the last real step forward (the
   * heartbeat keeps going from a side thread even when the work is stuck; this doesn't). */
  since?: string;
  progress_at?: string;
  /** Done of total in a long organizing step (a batch of deletes). */
  progress?: { done: number; total: number };
  /** The background job running now ("pdfs", "headers"...), while the state stays idle. */
  job?: { name: string; started: string };
  /** What each background job had left after its last turn (0 = done). */
  background?: Record<string, number>;
  /** Request files waiting in requests/, by kind ("convert", "original"...), with the first few PDFs asked for. */
  waiting?: { counts: Record<string, number>; convert: string[]; at: string };
  /** "lanes" when the PC runs its work in four separate processes (lento_library/lanes.py, 2026-12-18 on). */
  mode?: string;
  /** Each lane's own line: conversions, importing, editing data, housekeeping. */
  lanes?: Partial<Record<LaneName, PcLane>>;
  /** Set while the watcher restarts (after an update, or asked from the app), waiting for the PDF converting now. */
  restarting?: string;
}

export type LaneName = "convert" | "import" | "edit" | "housekeeping";

/** One lane of the PC's watcher (lento_library/lanes.py merge): its own state, as the whole status used to be. */
export interface PcLane {
  state: string;
  current?: string | null;
  since?: string;
  progress_at?: string;
  progress?: { done: number; total: number };
  job?: { name: string; started: string };
  updating?: string;
  /** Stopped for a whole-library job in another lane (Readable names, Start fresh). */
  held?: boolean;
  checked?: [number, number];
  current_files?: string[];
  batch?: { total: number; done: number; started: string };
  page?: { pdf: string; page: number; pages: number };
  /** The convert lane: the piece folder converting now. */
  folder?: string;
  /** The process is running and checking in. */
  running: boolean;
  heartbeat?: string;
  background?: Record<string, number>;
}

export interface FlatFlag {
  out_of_credits: boolean;
  /** When it ran out (ISO), and on which PDF. */
  since?: string;
  pdf?: string;
  message?: string;
  /** Flat's balance at the PC's last look (every 10 minutes while flagged), and when. */
  credits?: number;
  checked?: string;
}

/** Flat is flagged out of credits on the PC. */
export const flatOut = (s: PcStatus | null | undefined): FlatFlag | null => (s?.flat?.out_of_credits ? s.flat : null);

/** Where the ✕ on the out-of-credits box keeps which run-out was closed (its `since`): closed in Convert or Settings,
 * it stays closed in both until Flat runs out again. The "Out of credits: skipped" note by Flat in Settings stays. */
export const FLAT_CLOSED_KEY = "flat.closed";

/** Does a conversion's failure reason say Flat ran out of credits? (flat_runner.py OUT_OF_CREDITS) */
export const isOutOfCredits = (error: string | undefined | null): boolean => !!error && /Flat is out of credits|out of Flat credits/i.test(error);

export interface HomrLearning {
  scores: number;
  per_100_bars: number | null;
  top: { label: string; count: number }[];
  fixes_on: string[];
  staves: number;
  worth_from: number;
}

/**
 * How long a heartbeat may be missing before the PC counts as off. Google Drive for Desktop on the PC can fall well
 * behind on uploading (20+ minutes seen while it was busy with big files), so the app's copy of _status.json can be old
 * while the watcher is fine. Until this long, an old heartbeat only means "late": not heard from lately.
 */
export const PC_OFF_AFTER_MS = 45 * 60_000;

/** on: heard from recently. late: not heard from for a while, most likely Google Drive behind. off: stopped, or silent too long. */
export type PcSeen = "on" | "late" | "off";

export function pcSeen(s: PcStatus, now = Date.now()): PcSeen {
  if (s.state === "stopped") return "off";
  const age = now - Date.parse(s.heartbeat);
  if (!Number.isFinite(age)) return "off";
  const looks = Math.max(3, 3 * (s.interval_s || 30)) * 1000 + 120_000;
  // newer watchers renew the heartbeat during a conversion; older ones hold it, so allow an hour for those
  const fresh = s.state === "converting" && !s.batch ? 3600_000 : looks;
  if (age < fresh) return "on";
  return age < Math.max(fresh, PC_OFF_AFTER_MS) ? "late" : "off";
}

/** Is the watcher (probably) running? "Late" counts: a slow Google Drive upload isn't a PC that's off. */
export function pcOnline(s: PcStatus, now = Date.now()): boolean {
  return pcSeen(s, now) !== "off";
}

export interface Piece {
  id: string;
  title: string;
  composer: string;
  catalog_no?: string;
  key?: string;
  clefs?: string;
  positions?: string;
  notes?: string;
  /** From catalog.csv's newer columns (filled by `lento-library details` from a spreadsheet). */
  year?: string;
  /** Set when `instrumentation` was read from the PDFs themselves rather than the catalog (a guess to confirm). */
  instrumentation_from_scan?: boolean;
  /** Set when `instrumentation` was read from the piece's MusicXML part names (catalog.csv empty); typing one in Edit replaces it. */
  instrumentation_from_musicxml?: boolean;
  genre?: string;
  instrumentation?: string;
  level?: string;
  /** A recording to hear the piece: https://youtu.be/<id>, with ?t=<seconds> when it starts later (core/library/youtube.ts). */
  youtube?: string;
  tags?: string[];
  /** Its details were approved in Library > Details: the PC's online check leaves it alone until it is unlocked. */
  locked?: boolean;
  /** True when any edition has a MusicXML. */
  musicxml?: boolean;
  /** When the library found the piece's first file (the earliest of its files' discovered). */
  discovered?: string;
  files: LibraryFile[];
}

export interface LibraryIndex {
  format: "lento-library";
  version: number;
  generated: string;
  pieces: Piece[];
}

export function parseIndex(text: string): LibraryIndex {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("library.json is not valid JSON. Run lento-library build again.");
  }
  const d = data as Partial<LibraryIndex>;
  if (d?.format !== "lento-library" || !Array.isArray(d.pieces)) throw new Error("This library.json was not made by lento-library build.");
  if ((d.version ?? 0) > 1) throw new Error("This library.json is newer than the app. Reload the app to update it.");
  const pieces = d.pieces.filter((p): p is Piece => !!p && typeof p.id === "string" && Array.isArray(p.files));
  return { format: "lento-library", version: d.version ?? 1, generated: d.generated ?? "", pieces };
}

/** Lowercase, accents removed, so "saint saens" finds "Saint-Saëns". */
export function fold(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[-_]/g, " ");
}

function haystack(p: Piece): string {
  return fold(
    [p.title, p.composer, p.id, p.catalog_no, p.key, p.year, p.genre, p.instrumentation, p.level, ...(p.tags ?? []), ...p.files.map((f) => f.edition ?? "")].join(" "),
  );
}

const cache = new WeakMap<Piece, string>();

/** Every word of the query must appear somewhere in the piece (and it has the tag, if one is given). Keeps the order. */
export function matching(pieces: Piece[], query: string, tag = ""): Piece[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length && !tag) return pieces.slice();
  return pieces.filter((p) => {
    if (tag && !p.tags?.includes(tag)) return false;
    let h = cache.get(p);
    if (h === undefined) cache.set(p, (h = haystack(p)));
    return words.every((w) => h!.includes(w));
  });
}

const byName = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/** matching(), sorted by composer, then title. */
export function search(pieces: Piece[], query: string, tag = ""): Piece[] {
  return matching(pieces, query, tag).sort((a, b) => byName.compare(a.composer, b.composer) || byName.compare(a.title, b.title));
}

export function allTags(pieces: Piece[]): string[] {
  return [...new Set(pieces.flatMap((p) => p.tags ?? []))].sort();
}

/** Accepts a Drive folder link (…/folders/<id>…, ?id=<id>) or a bare id. */
export function folderIdFromLink(text: string): string | null {
  const t = text.trim();
  const m = t.match(/\/folders\/([\w-]{10,})/) ?? t.match(/[?&]id=([\w-]{10,})/);
  if (m) return m[1];
  return /^[\w-]{10,}$/.test(t) ? t : null;
}

/** The MusicXML to practise from for this file: the file itself, or the one beside a PDF. */
export function musicxmlOf(f: LibraryFile): LibraryFile | null {
  if (f.kind === "musicxml") return f;
  return f.musicxml
    ? { name: f.musicxml, kind: "musicxml", variant: f.variant, quality: f.quality, ...(f.quality_note ? { quality_note: f.quality_note } : {}), from: f.from, ...(f.review ? { review: f.review } : {}), ...(f.made_by ? { made_by: f.made_by } : {}), instruments: f.instruments, bars: f.bars }
    : null;
}

/** The word for an approved score: a MusicXML put in the library by hand was imported, not approved after converting. */
export const approvedWord = (f: LibraryFile | null | undefined): string => (f?.made_by === "added" ? "Imported" : "Approved");

/** "convert__<pdf name without .pdf>.json", the file `lento-library convert` looks for. */
export function requestName(f: LibraryFile): string {
  return requestNameOf(f.name);
}

export function requestNameOf(pdfName: string): string {
  return `convert__${pdfName.replace(/\.pdf$/i, "")}.json`;
}

/**
 * Still importing: a PDF the PC filed from inbox/ but hasn't finished checking (scan grade, split check, and for a
 * poor or doubtful scan its cleaned copy). The Library shows "Importing" beside the date until it's done. PDFs that
 * came with MusicXML, or that the PC drew from MusicXML, have nothing to check.
 */
export function isImporting(f: LibraryFile): boolean {
  if (f.kind !== "pdf" || f.musicxml || f.rendered || f.from === "musescore" || f.pdf_review === "approved") return false; // approved before intake was automatic: never cleaned
  if (!f.scan || !f.split_checked) return true;
  return (f.scan === "check" || f.scan === "poor") && typeof f.cleaned !== "string";
}

export const pieceImporting = (p: Piece): boolean => p.files.some(isImporting);
