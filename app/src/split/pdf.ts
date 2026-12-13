/**
 * The PDF side of splitting, with pdf.js (Mozilla's PDF reader, the one in Firefox): page pictures for choosing
 * where each piece starts, the PDF's bookmarks, and copying a run of pages into a new PDF. pdf.js is large, so it
 * loads only when the splitter opens, and its heavy work (reading the file, decoding scans) runs in its own worker,
 * off the page. It copies pages without changing them, and it copes with the permission-locked PDFs many free
 * sheet music sites publish.
 */
import { pdfjs, type PdfDoc } from "../core/pdf";
import type { Bookmark } from "./plan";

export { drawPage, type PdfDoc } from "../core/pdf";

/** Opens the PDF. pdf.js takes over the bytes, so pass a copy if you still need them. */
export async function openPdf(bytes: Uint8Array): Promise<PdfDoc> {
  const m = await pdfjs();
  try {
    return await m.getDocument({ data: bytes }).promise;
  } catch (e) {
    if ((e as { name?: string }).name === "PasswordException") throw new Error("This PDF needs a password to open, so it can't be split here.");
    throw new Error(`Couldn't read this PDF (${(e as Error).message}).`);
  }
}

/** The PDF's bookmarks (top level), with the page each points at. Empty when it has none. */
export async function bookmarks(doc: PdfDoc): Promise<Bookmark[]> {
  try {
    const outline = (await doc.getOutline()) ?? [];
    const out: Bookmark[] = [];
    for (const item of outline) {
      let dest = item.dest;
      if (typeof dest === "string") dest = await doc.getDestination(dest);
      const ref = Array.isArray(dest) ? dest[0] : null;
      if (ref == null) continue;
      const index = typeof ref === "number" ? ref : await doc.getPageIndex(ref as Parameters<PdfDoc["getPageIndex"]>[0]);
      out.push({ title: item.title ?? "", page: index + 1 });
    }
    return out;
  } catch {
    return []; // broken bookmarks are no reason not to split
  }
}

/** A new PDF of pages `start` to `end` (from 1, inclusive). */
export async function extract(doc: PdfDoc, start: number, end: number): Promise<Uint8Array> {
  // pdf.js answers null (not an error) when it couldn't copy the pages, e.g. pdf.js 5's editor failed on streams
  // with a list of filters, which many scanned books have
  const out: Uint8Array | null = await doc.extractPages([{ document: null, includePages: [[start - 1, end - 1]] }]);
  if (!out) throw new Error(`couldn't copy ${start === end ? `page ${start}` : `pages ${start}–${end}`} out of this PDF`);
  return out;
}

type Span = { start: number; end: number; startY: number; endY: number };

/**
 * A new PDF of one piece: its pages, with the first cut from where the piece starts and the last cut where it ends,
 * when either is partway down a page (see crop.ts).
 */
export async function extractPart(doc: PdfDoc, p: Span): Promise<Uint8Array> {
  return cropToPart(await extract(doc, p.start, p.end), p);
}

/** Cuts the first and last page of a piece's pages (`bytes`, as `extract` made them) where the piece starts and ends. */
export async function cropToPart(
  bytes: Uint8Array,
  p: Span,
  open: (b: Uint8Array) => Promise<PdfDoc> = async (b) => (await pdfjs()).getDocument({ data: b }).promise,
): Promise<Uint8Array> {
  if (p.startY <= 0 && p.endY >= 1) return bytes;
  const [{ cropPages }, out] = await Promise.all([import("./crop"), open(bytes.slice())]);
  try {
    const n = out.numPages;
    const want: [number, number, number][] = n === 1 ? [[1, p.startY, p.endY]] : [[1, p.startY, 1], [n, 0, p.endY]];
    const crops = [];
    for (const [i, top, bottom] of want) {
      if (top <= 0 && bottom >= 1) continue;
      const page = await out.getPage(i);
      crops.push({ num: page.ref!.num, view: [...page.view], rotate: page.rotate, top, bottom });
    }
    return cropPages(bytes, crops);
  } finally {
    await out.loadingTask.destroy();
  }
}
