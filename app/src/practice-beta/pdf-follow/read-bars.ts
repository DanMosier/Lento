/**
 * Where each bar of a score is on its PDF, and where its notes are. Every page is drawn off screen, one at a time with a
 * breath in between so taps and scrolling stay smooth, and a worker does the measuring and matching. Nothing leaves the
 * device.
 */
import type { PdfDoc } from "../../core/pdf";
import type { Job } from "./follow.worker";
import type { Bar, BarPlace } from "./match";
import type { PageNotes } from "./match-all";
import type { BarNotes } from "./score-notes";

const WIDTH = 1400; // pixels across: a barline on a scan needs this much to be told from a stem

/**
 * Hands the bars to `onBars` as soon as they are known (an empty list means the PDF and the score don't seem to match), then
 * gives the notes, page by page. Null when `stopped()` turned true on the way. `only`: the pages to look at (null: all).
 */
export async function readPdf(doc: PdfDoc, only: number[] | null, bars: Bar[], notes: BarNotes, stopped: () => boolean, onBars: (places: (BarPlace | null)[]) => void): Promise<PageNotes[] | null> {
  const worker = new Worker(new URL("./follow.worker.ts", import.meta.url), { type: "module" });
  let fail: (e: Error) => void = () => {};
  let done: (out: unknown) => void = () => {};
  worker.onmessage = (e: MessageEvent<{ out?: unknown; error?: string }>) => (e.data.error ? fail(new Error(e.data.error)) : done(e.data.out));
  worker.onerror = () => fail(new Error("couldn't start reading the pages"));
  const ask = <T>(job: Job, move: Transferable[] = []): Promise<T> =>
    new Promise((ok, no) => {
      done = ok as (out: unknown) => void;
      fail = no;
      worker.postMessage(job, move);
    });
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      if (only && !only.includes(n)) continue;
      if (stopped()) return null;
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: WIDTH / page.getViewport({ scale: 1 }).width });
      canvas.width = Math.round(vp.width);
      canvas.height = Math.round(vp.height);
      await page.render({ canvas, viewport: vp, background: "#fff" }).promise;
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      page.cleanup();
      await ask({ page: n, rgba: img.data.buffer, w: img.width, h: img.height }, [img.data.buffer]);
      await new Promise((r) => setTimeout(r, 0));
    }
    if (stopped()) return null;
    const places = await ask<(BarPlace | null)[]>({ bars, notes });
    if (stopped()) return null;
    onBars(places);
    const out: PageNotes[] = [];
    for (let n = 1; n <= doc.numPages; n++) out.push(await ask<PageNotes>({ spots: n }));
    return stopped() ? null : out;
  } finally {
    worker.terminate();
    canvas.width = canvas.height = 0; // gives the memory back now, not when it's next collected
  }
}
