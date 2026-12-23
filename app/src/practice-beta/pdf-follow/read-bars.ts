/**
 * Where each bar of a score is on its PDF. Every page is drawn off screen, one at a time with a breath in between so
 * taps and scrolling stay smooth, and a worker does the measuring and matching. Nothing leaves the device.
 */
import type { PdfDoc } from "../../core/pdf";
import type { Line } from "./barlines";
import type { Bar, BarPlace } from "./match";

const WIDTH = 1400; // pixels across: a barline on a scan needs this much to be told from a stem

/** Null when `stopped()` turned true on the way. An empty list means the PDF and the score don't seem to match. */
export async function readBars(doc: PdfDoc, bars: Bar[], stopped: () => boolean): Promise<(BarPlace | null)[] | null> {
  const worker = new Worker(new URL("./follow.worker.ts", import.meta.url), { type: "module" });
  let fail: (e: Error) => void = () => {};
  let done: (out: unknown) => void = () => {};
  worker.onmessage = (e: MessageEvent<{ out?: unknown; error?: string }>) => (e.data.error ? fail(new Error(e.data.error)) : done(e.data.out));
  worker.onerror = () => fail(new Error("couldn't start reading the pages"));
  const ask = <T>(job: object, move: Transferable[] = []): Promise<T> =>
    new Promise((ok, no) => {
      done = ok as (out: unknown) => void;
      fail = no;
      worker.postMessage({ id: 0, ...job }, move);
    });
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  try {
    const lines: Line[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      if (stopped()) return null;
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: WIDTH / page.getViewport({ scale: 1 }).width });
      canvas.width = Math.round(vp.width);
      canvas.height = Math.round(vp.height);
      await page.render({ canvas, viewport: vp, background: "#fff" }).promise;
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      page.cleanup();
      lines.push(...(await ask<Line[]>({ page: n, rgba: img.data.buffer, w: img.width, h: img.height }, [img.data.buffer])));
      await new Promise((r) => setTimeout(r, 0));
    }
    if (stopped()) return null;
    return await ask<(BarPlace | null)[]>({ bars, lines });
  } finally {
    worker.terminate();
    canvas.width = canvas.height = 0; // gives the memory back now, not when it's next collected
  }
}
