/**
 * Where each bar of a score is on its PDF, and where its notes are. Every page is drawn off screen, one at a time with a
 * breath in between so taps and scrolling stay smooth, and a worker does the measuring and matching. Nothing leaves the
 * device.
 */
import type { PdfDoc } from "../pdf";
import type { Job } from "./follow.worker";
import type { Bar, BarPlace } from "./match";
import type { PageNotes } from "./match-all";
import type { TapPlace } from "./place-notes";
import type { BarNotes } from "./score-notes";

const WIDTH = 1400; // pixels across: a barline on a scan needs this much to be told from a stem

/** The part of a page to look at, in fractions down it. */
export type Stretch = [top: number, bottom: number];

/**
 * A PDF's pages, read once. The score can then be matched to them again and again (after each fix, in the Review window)
 * without drawing the pages anew, until close().
 */
export class PageReader {
  private worker = new Worker(new URL("./follow.worker.ts", import.meta.url), { type: "module" });
  private fail: (e: Error) => void = () => {};
  private done: (out: unknown) => void = () => {};
  private pages: Promise<void> | null = null;
  private last: Promise<unknown> = Promise.resolve();
  private closed = false;

  /** `only`: the pages to look at (null: all). `kept` says which stretches of a page (from 1) hold the music, for a PDF of which only a part was converted. */
  constructor(private doc: PdfDoc, private only: number[] | null, private kept: ((page: number) => Stretch[]) | null = null) {
    this.worker.onmessage = (e: MessageEvent<{ out?: unknown; error?: string }>) => (e.data.error ? this.fail(new Error(e.data.error)) : this.done(e.data.out));
    this.worker.onerror = () => this.fail(new Error("couldn't start reading the pages"));
  }

  private ask<T>(job: Job, move: Transferable[] = []): Promise<T> {
    return new Promise((ok, no) => {
      this.done = ok as (out: unknown) => void;
      this.fail = no;
      this.worker.postMessage(job, move);
    });
  }

  /**
   * Hands the bars to `onBars` as soon as they are known (an empty list means the PDF and the score don't seem to match), then
   * gives the notes, page by page. Null when `stopped()` turned true on the way. One at a time: a second call waits.
   */
  match(bars: Bar[], notes: BarNotes, stopped: () => boolean, onBars: (places: (BarPlace | null)[]) => void): Promise<PageNotes[] | null> {
    const run = async (): Promise<PageNotes[] | null> => {
      const off = () => this.closed || stopped();
      if (off()) return null;
      await (this.pages ??= this.read());
      if (off()) return null;
      const places = await this.ask<(BarPlace | null)[]>({ bars, notes });
      if (off()) return null;
      onBars(places);
      const out: PageNotes[] = [];
      for (let n = 1; n <= this.doc.numPages; n++) {
        out.push(await this.ask<PageNotes>({ spots: n }));
        if (off()) return null;
      }
      return out;
    };
    const mine = this.last.then(run);
    this.last = mine.catch(() => {});
    return mine;
  }

  /** The notes on a few pages after some were edited: the bars stay where they were found, so this is quick. By page, from 1. */
  renote(notes: BarNotes, pages: number[], stopped: () => boolean): Promise<Map<number, PageNotes> | null> {
    const run = async (): Promise<Map<number, PageNotes> | null> => {
      const off = () => this.closed || stopped();
      if (off()) return null;
      await this.ask<null>({ renote: notes });
      const out = new Map<number, PageNotes>();
      for (const n of pages) {
        if (off()) return null;
        out.set(n, await this.ask<PageNotes>({ spots: n }));
      }
      return off() ? null : out;
    };
    const mine = this.last.then(run);
    this.last = mine.catch(() => {});
    return mine;
  }

  /** What is printed at a point of a page: which staff and step, and whether it is a note head. */
  tap(page: number, x: number, y: number): Promise<TapPlace | null> {
    const mine = this.last.then(() => (this.closed ? null : this.ask<TapPlace | null>({ tap: page, x, y })));
    this.last = mine.catch(() => {});
    return mine;
  }

  private async read(): Promise<void> {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    try {
      for (let n = 1; n <= this.doc.numPages; n++) {
        if (this.closed) return;
        if (this.only && !this.only.includes(n)) continue;
        const page = await this.doc.getPage(n);
        const vp = page.getViewport({ scale: WIDTH / page.getViewport({ scale: 1 }).width });
        canvas.width = Math.round(vp.width);
        canvas.height = Math.round(vp.height);
        await page.render({ canvas, viewport: vp, background: "#fff" }).promise;
        if (this.kept) blankOutside(ctx, this.kept(n));
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        page.cleanup();
        if (this.closed) return;
        await this.ask({ page: n, rgba: img.data.buffer, w: img.width, h: img.height }, [img.data.buffer]);
        await new Promise((r) => setTimeout(r, 0));
      }
    } finally {
      canvas.width = canvas.height = 0; // gives the memory back now, not when it's next collected
    }
  }

  close(): void {
    this.closed = true;
    this.worker.terminate();
    this.done(null); // whoever is waiting for an answer sees that it's over
  }
}

/** Paints white over everything but the kept stretches of a page. */
function blankOutside(ctx: CanvasRenderingContext2D, kept: Stretch[]): void {
  const { width, height } = ctx.canvas;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#fff";
  let from = 0;
  for (const [top, bottom] of [...kept, [1, 1] as Stretch]) {
    if (top > from) ctx.fillRect(0, from * height, width, (top - from) * height);
    from = Math.max(from, bottom);
  }
}
