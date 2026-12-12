/**
 * Approving a PDF in PDF review: a small `<pdf stem>.import.json` beside it, which the PC's library index picks up
 * (pdf_review in library.json), plus a note on this device until the index shows it, so Convert offers it at once.
 */
import { store } from "../core/app";
import type { DriveLibrary } from "../core/library/library";
import type { LibraryFile, Piece } from "../core/library/model";
import type { Approved } from "./stage";

const KEY = "import.approved";

export const approvedHere = {
  all: (): Approved => store.get<Approved>(KEY) ?? {},
  save: (a: Approved): void => store.set(KEY, a),
};

export type Use = "original" | "cleaned";

const stem = (name: string) => name.replace(/\.pdf$/i, "");

export async function approvePdf(lib: DriveLibrary, piece: Piece, pdf: LibraryFile, use: Use | "" = ""): Promise<void> {
  const at = new Date().toISOString();
  await lib.writeSidecar(piece.id, `${stem(pdf.name)}.import.json`, { status: "approved", at, ...(use ? { use } : {}) });
  approvedHere.save({ ...approvedHere.all(), [pdf.name]: at });
}

/** Takes an approval back: the PDF returns to PDF review (and leaves Convert's list). */
export async function unapprovePdf(lib: DriveLibrary, piece: Piece, pdf: LibraryFile): Promise<void> {
  await lib.writeSidecar(piece.id, `${stem(pdf.name)}.import.json`, { status: "withdrawn", at: new Date().toISOString() });
  const here = approvedHere.all();
  delete here[pdf.name];
  approvedHere.save(here);
}

const DELETED_KEY = "import.deleted";

/**
 * PDFs deleted in PDF review on this device, by name: hidden at once, until the index no longer lists them (the PC
 * moves them to "Deleted (recoverable)" in the library folder, lento_library/originals.py).
 */
export const deletedHere = {
  all: (): Record<string, string> => store.get<Record<string, string>>(DELETED_KEY) ?? {},
  has: (name: string): boolean => name in deletedHere.all(),
  add: (name: string): void => store.set(DELETED_KEY, { ...deletedHere.all(), [name]: new Date().toISOString() }),
  remove: (name: string): void => {
    const all = deletedHere.all();
    delete all[name];
    store.set(DELETED_KEY, all);
  },
  /** Forgets the ones the index has caught up with. */
  tidy: (pieces: Piece[]): void => {
    const all = deletedHere.all();
    if (!Object.keys(all).length) return;
    const there = new Set(pieces.flatMap((p) => p.files.map((f) => f.name)));
    const left = Object.fromEntries(Object.entries(all).filter(([n]) => there.has(n)));
    if (Object.keys(left).length !== Object.keys(all).length) store.set(DELETED_KEY, left);
  },
};

/** The pieces without the PDFs deleted here (a piece left with no files drops out). */
export function withoutDeleted(pieces: Piece[]): Piece[] {
  const gone = deletedHere.all();
  if (!Object.keys(gone).length) return pieces;
  const out: Piece[] = [];
  for (const p of pieces) {
    if (!p.files.some((f) => f.name in gone)) out.push(p);
    else {
      const files = p.files.filter((f) => !(f.name in gone) && !(f.kind === "musicxml" && p.files.some((g) => g.name in gone && g.musicxml === f.name)));
      if (files.length) out.push({ ...p, files });
    }
  }
  return out;
}
