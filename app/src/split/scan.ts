/**
 * Reads the pages of a PDF for the splitter's suggestions: draws each page small (off screen), hands the picture to
 * a worker that measures it (detect.worker.ts), and keeps the result for snapping cuts by hand. One page at a time,
 * with a pause between, so scrolling and tapping stay smooth while it works.
 */
import type { PageLayout, TextBit } from "./detect";
import type { PdfDoc } from "./pdf";

const WIDTH = 800; // pixels across: enough to see staff lines in a scan, small enough to be quick

type Waiting = { ok: (l: PageLayout) => void; fail: (e: Error) => void };

export class PageReader {
  private worker: Worker | null = null;
  private noWorker = false;
  private jobs = new Map<number, Waiting>();
  private nextId = 1;
  private canvas: HTMLCanvasElement | null = null;
  private cache = new Map<number, Promise<PageLayout>>();
  private done = new Map<number, PageLayout>();

  constructor(private doc: PdfDoc) {}

  /** A page already measured, if it has been. */
  known(page: number): PageLayout | undefined {
    return this.done.get(page);
  }

  /** Measures a page (once). */
  layout(page: number): Promise<PageLayout> {
    let p = this.cache.get(page);
    if (!p) {
      p = this.measure(page).then((l) => {
        this.done.set(page, l);
        return l;
      });
      p.catch(() => this.cache.delete(page));
      this.cache.set(page, p);
    }
    return p;
  }

  /** Measures every page in order. `stop()` returning true ends it early (what's done so far is returned). */
  async all(progress: (done: number) => void, stop: () => boolean): Promise<(PageLayout | undefined)[]> {
    const out: (PageLayout | undefined)[] = [];
    for (let n = 1; n <= this.doc.numPages; n++) {
      if (stop()) break;
      try {
        out.push(await this.layout(n));
      } catch {
        out.push(undefined); // a page that won't draw doesn't stop the rest
      }
      progress(n);
      await new Promise((r) => setTimeout(r, 0)); // let taps and scrolling in between pages
    }
    return out;
  }

  destroy(): void {
    this.worker?.terminate();
    this.worker = null;
    for (const j of this.jobs.values()) j.fail(new Error("closed"));
    this.jobs.clear();
    this.canvas = null;
  }

  private async measure(n: number): Promise<PageLayout> {
    const page = await this.doc.getPage(n);
    const base = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: WIDTH / base.width });
    const canvas = (this.canvas ??= document.createElement("canvas"));
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    await page.render({ canvas, viewport: vp, background: "#fff" }).promise;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const text: TextBit[] = [];
    try {
      const content = await page.getTextContent();
      for (const item of content.items) {
        if (!("str" in item) || !item.str.trim()) continue;
        const [, , c, d, e, f] = item.transform as number[];
        const size = Math.hypot(c, d) * vp.scale;
        const [x, y] = vp.convertToViewportPoint(e, f);
        text.push({ str: item.str, x: x / vp.width, y: (y - size) / vp.height, size: size / vp.height });
      }
    } catch {
      /* no text is fine: scans have none */
    }
    page.cleanup();
    return this.analyze(img, text);
  }

  private async analyze(img: ImageData, text: TextBit[]): Promise<PageLayout> {
    if (!this.noWorker && !this.worker) {
      try {
        this.worker = new Worker(new URL("./detect.worker.ts", import.meta.url), { type: "module" });
        this.worker.onmessage = (e: MessageEvent<{ id: number; layout?: PageLayout; error?: string }>) => {
          const job = this.jobs.get(e.data.id);
          this.jobs.delete(e.data.id);
          if (e.data.layout) job?.ok(e.data.layout);
          else job?.fail(new Error(e.data.error ?? "couldn't read the page"));
        };
      } catch {
        this.noWorker = true;
      }
    }
    if (!this.worker) {
      // no workers here: measure on the page (slower to the touch, but still works)
      const { analyzePage, toGray } = await import("./detect");
      return analyzePage(toGray(img.data, img.width, img.height), img.width, img.height, text);
    }
    const id = this.nextId++;
    return new Promise((ok, fail) => {
      this.jobs.set(id, { ok, fail });
      this.worker!.postMessage({ id, rgba: img.data.buffer, w: img.width, h: img.height, text }, [img.data.buffer]);
    });
  }
}
