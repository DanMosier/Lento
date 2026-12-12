/**
 * Where each PDF is on its way through Import, worked out from library.json (and approvals made on this device that
 * the index doesn't show yet). Pure functions, so they're cheap and tested on their own.
 *
 *   checking   filed in the library, but the PC hasn't graded the scan or checked it for splitting yet
 *   review     checked: waiting for you in PDF review
 *   approved   approved in PDF review: offered in Convert
 *   converted  has MusicXML (or came with it): reviewed in Convert › Review
 */
import type { LibraryFile, LibraryIndex, Piece } from "../core/library/model";

export type Stage = "checking" | "review" | "approved" | "converted";
const ORDER: Stage[] = ["checking", "review", "approved", "converted"];

/** PDF name -> when it was approved on this device. */
export type Approved = Record<string, string>;

export const isApproved = (f: LibraryFile, here: Approved): boolean => f.pdf_review === "approved" || !!here[f.name];

/** `skipChecks`: you asked to review PDFs the PC hasn't finished checking. */
export function pdfStage(f: LibraryFile, here: Approved, skipChecks = false): Stage | null {
  if (f.kind !== "pdf") return null;
  if (f.musicxml || f.from === "musescore") return "converted";
  if (isApproved(f, here)) return "approved";
  if (!skipChecks && !checksDone(f)) return "checking";
  return "review";
}

/** The PC has graded the scan and read it for splitting. */
export const checksDone = (f: LibraryFile): boolean => !!f.scan && !!f.split_checked;

/** A piece is where its least advanced PDF is (a piece of MusicXML files only is converted). */
export function pieceStage(p: Piece, here: Approved, skipChecks = false): Stage {
  let best = ORDER.length - 1;
  for (const f of p.files) {
    const s = pdfStage(f, here, skipChecks);
    if (s) best = Math.min(best, ORDER.indexOf(s));
  }
  return ORDER[best];
}

/** The PDFs of a piece still waiting for approval (not converted, not approved). */
export const toApprove = (p: Piece, here: Approved): LibraryFile[] =>
  p.files.filter((f) => f.kind === "pdf" && !f.musicxml && f.from !== "musescore" && !isApproved(f, here));

export interface StageLists {
  checking: Piece[];
  review: Piece[];
  approved: Piece[];
  all: Piece[];
}

/** Every piece sorted by stage. Exercises (generated MusicXML, no PDF) are only in "all". */
const byTitle = new Intl.Collator().compare; // same order as localeCompare, many times faster over a big library

/** Each piece in its stage. `sort` false only counts them (the tab labels): no sorting, which is the costly part. */
export function sortStages(pieces: Piece[], here: Approved, skipChecks = false, sort = true): StageLists {
  const out: StageLists = { checking: [], review: [], approved: [], all: [] };
  for (const p of pieces) {
    out.all.push(p);
    const s = pieceStage(p, here, skipChecks);
    if (s === "checking") out.checking.push(p);
    else if (s === "review") out.review.push(p);
    else if (s === "approved") out.approved.push(p);
  }
  if (!sort) return out;
  // newest first while checking (what you just imported is what you look for), and in review
  const newest = (a: Piece, b: Piece) => {
    const x = a.discovered ?? "";
    const y = b.discovered ?? "";
    return x < y ? 1 : x > y ? -1 : byTitle(a.title, b.title);
  };
  out.checking.sort(newest);
  out.review.sort(newest);
  out.approved.sort((a, b) => byTitle(a.title, b.title));
  out.all.sort((a, b) => byTitle(a.title, b.title));
  return out;
}

/** The checks the PC runs on an imported PDF, and whether each is done, for the Checking on your PC list. */
export function checkSteps(f: LibraryFile): { label: string; done: boolean }[] {
  const steps = [
    { label: f.scan ? `scan graded: ${f.scan}` : "grading the scan", done: !!f.scan },
    { label: f.split_checked ? (f.split_pieces ? `holds ${f.split_pieces} pieces?` : "one piece") : "checking for several pieces", done: !!f.split_checked },
  ];
  if (f.scan === "check" || f.scan === "poor")
    steps.push({ label: f.cleaned ? "cleaned copy made" : f.cleaned === "" ? "nothing to clean" : "making a cleaned copy", done: typeof f.cleaned === "string" });
  return steps;
}

/** Where a PDF's cleaned copy is in the library (lento_library/clean_scans.py). */
export const cleanedPath = (pieceId: string, pdf: string): string => `_cleaned/${pieceId}/${pdf}`;

/** Approvals made here that the index now shows (or whose PDF is gone): no longer needed on this device. */
export function tidyApproved(here: Approved, pieces: Piece[]): Approved {
  const pdfs = new Map<string, LibraryFile>();
  for (const p of pieces) for (const f of p.files) if (f.kind === "pdf") pdfs.set(f.name, f);
  const out: Approved = {};
  for (const [name, at] of Object.entries(here)) {
    const f = pdfs.get(name);
    if (f && f.pdf_review !== "approved" && !f.musicxml) out[name] = at;
  }
  return out;
}

/** Who made a score's MusicXML, in words (library.json made_by / engine). */
export function sourceLabel(f: LibraryFile): string {
  const engine = f.engine ? ({ homr: "homr", legato: "Legato", audiveris: "Audiveris", flat: "Flat" } as Record<string, string>)[f.engine] ?? f.engine : "";
  switch (f.made_by ?? (f.from === "musescore" ? "musescore" : "")) {
    case "lento":
      return engine ? `Converted by Lento (${engine})` : "Converted by Lento";
    case "flat":
      return "Converted by Flat";
    case "musescore":
      return "Exported from MuseScore";
    case "soundslice":
      return "Read by Soundslice";
    case "added":
      return "Added by hand";
    default:
      return "";
  }
}

const INTERNAL = ["homr", "legato", "audiveris"];

/** MusicXML beside a PDF that Lento's own engines made (library.json made_by / engine): what Start fresh deletes
 * (the same rule as lento_library/reset.py lento_scores). */
export function lentoConverted(index: LibraryIndex | null): number {
  let n = 0;
  for (const p of index?.pieces ?? [])
    for (const f of p.files) if (f.kind === "pdf" && f.musicxml && f.made_by === "lento" && INTERNAL.includes(f.engine ?? "")) n++;
  return n;
}
