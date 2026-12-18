/**
 * Opens the PDF splitter on a library PDF (Convert's Split button, and the Library's "n pieces?"). Everything it
 * needs loads now, on the tap, so neither screen carries the splitter's code. Saving marks the PDF split, so its
 * "n pieces?" goes away, and the PC moves the whole book to Originals (pre-split).
 */
import { library } from "../core/library/connection";
import type { LibraryFile, Piece } from "../core/library/model";
import type { Cut } from "./plan";

/** `done` runs once the pieces are saved (the Library's "Before converting" uses it). */
export async function openBook(piece: Piece, file: LibraryFile, cuts?: Cut[], done?: () => void): Promise<void> {
  const lib = library();
  if (!lib) throw new Error("your library isn't connected yet");
  const [{ openSplitter }, { collectPieces }, { changeSplit }, { setSplit }] = await Promise.all([
    import("./ui"),
    import("../core/library/collect"),
    import("../convert/split-store"),
    import("../convert/split-list"),
  ]);
  await openSplitter({
    pdfName: file.name,
    title: piece.title,
    composer: piece.composer,
    cuts,
    load: () => lib.downloadPdf(piece, file),
    save: (folder, files, progress) => lib.saveSplit(folder, files, progress),
    saved: () => {
      changeSplit((l) => setSplit(l, piece.id, file.name, piece.title, "done"));
      done?.();
    },
    moveOriginal: () => lib.originalRequest("move", piece.id, file.name),
    collect: collectPieces,
  });
}
