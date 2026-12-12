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
