/**
 * pdf.js (Mozilla's PDF reader, the one in Firefox), shared by the features that show PDFs. It is large, so it loads
 * the first time a PDF is opened, and its heavy work runs in its own worker, off the page.
 */
import type { PDFDocumentProxy } from "pdfjs-dist";

type PdfJs = typeof import("pdfjs-dist");
let lib: Promise<PdfJs> | null = null;

export function pdfjs(): Promise<PdfJs> {
  lib ??= Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")])
    .then(([m, worker]) => {
      m.GlobalWorkerOptions.workerSrc = worker.default;
      return m;
    })
    .catch((e: unknown) => {
      lib = null; // offline the first time: try again next time
      throw e;
    });
  return lib;
}

export type PdfDoc = PDFDocumentProxy;

/** Draws a page into the canvas, `width` CSS pixels wide (sharp on high-density screens). */
export async function drawPage(doc: PdfDoc, pageNo: number, canvas: HTMLCanvasElement, width: number): Promise<void> {
  const page = await doc.getPage(pageNo);
  const base = page.getViewport({ scale: 1 });
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const vp = page.getViewport({ scale: (width * dpr) / base.width });
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  await page.render({ canvas, viewport: vp }).promise;
  page.cleanup();
}
