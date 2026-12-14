/**
 * "Crop score area" beside a PDF waiting to be converted (Import › Convert, the Review window, PDF review): opens the
 * splitter's pages in crop mode (split/ui.ts, loaded only now) to choose which sections the converter reads. That is
 * saved as `<pdf stem>.crop.json` beside the PDF (split/crop-note.ts); the PC converts a temporary copy of only those
 * sections and leaves the PDF alone (lento_convertpdf/crop.py). Until the PC's index shows the note, this device
 * remembers it, so the lists show it at once.
 */
import { store } from "../core/app";
import { library, libraryChanged } from "../core/library/connection";
import type { LibraryFile, Piece } from "../core/library/model";

const KEY = "import.crop";

/** Crops saved on this device the index doesn't show yet: PDF name -> what is read ("" = cleared). */
const here = (): Record<string, string> => store.get<Record<string, string>>(KEY) ?? {};

/** What the converter reads of this PDF, in words ("pages 2-3 of 6"), or "" when it reads the whole PDF. */
export function cropOf(file: LibraryFile): string {
  const mine = here();
  if (file.name in mine) {
    if (mine[file.name] === (file.crop ?? "")) {
      delete mine[file.name]; // the index has caught up
      store.set(KEY, mine);
    } else return mine[file.name];
  }
  return file.crop ?? "";
}

/** A short line for a list row: "Crop: pages 2-3 of 6", or "". */
export const cropLine = (file: LibraryFile): string => {
  const c = cropOf(file);
  return c ? `Crop: reads ${c}` : "";
};

/**
 * Opens the crop window on a PDF. `said` gets a line for the screen's status after a save or clear, and the lists
 * are redrawn.
 */
export async function openCrop(piece: Piece, file: LibraryFile, said?: (text: string) => void): Promise<void> {
  const lib = library();
  if (!lib) throw new Error("connect your library in Settings first");
  const [{ openSplitter }, { cropName, describeCrop, spansOf }] = await Promise.all([import("../split/ui"), import("../split/crop-note")]);
  const name = cropName(file.name);
  const note = await lib.readSidecar(piece.id, name).catch(() => null);
  await openSplitter({
    pdfName: file.name,
    title: piece.title || file.name,
    composer: piece.composer,
    load: () => lib.downloadPdf(piece, file),
    crop: {
      note,
      save: async (n) => {
        await lib.writeSidecar(piece.id, name, n);
        const spans = spansOf(n);
        const text = spans ? describeCrop(spans, n.pages ?? file.pages ?? 0) : "";
        store.set(KEY, { ...here(), [file.name]: text });
        libraryChanged();
        said?.(text ? `Crop saved for ${piece.title}: your PC reads ${text}.` : `Crop cleared for ${piece.title}: your PC reads the whole PDF.`);
      },
    },
  });
}

/** Clears a PDF's crop without opening the window: the PC reads the whole PDF again. */
export async function clearCrop(piece: Piece, file: LibraryFile): Promise<void> {
  const lib = library();
  if (!lib) throw new Error("connect your library in Settings first");
  const { cropName, clearedNote } = await import("../split/crop-note");
  await lib.writeSidecar(piece.id, cropName(file.name), clearedNote());
  store.set(KEY, { ...here(), [file.name]: "" });
  libraryChanged();
}
