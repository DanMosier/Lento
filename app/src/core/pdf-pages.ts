/**
 * A PDF's pages, one under the other: used by the PDF window and by Practice's PDF view. A page is drawn when it comes
 * near the screen and let go when it is far off, so a 200-page book costs no more memory than a short piece.
 * A bar can be highlighted on a page, with a line that moves through it.
 */
import { drawPage, type PdfDoc } from "./pdf";

const ZOOMS = [1, 1.25, 1.5, 2, 2.5, 3];

/** A box on a page, in fractions of the page. */
export interface PageBox {
  page: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface Sheet {
  el: HTMLElement;
  near: boolean;
  drawn: number; // the width it was drawn at, 0 when it isn't
  drawing: boolean;
}

export class PdfPages {
  private sheets: Sheet[] = [];
  private watch: IntersectionObserver;
  private resize: ResizeObserver;
  private timer = 0;
  private zoomAt = 0;
  private closed = false;
  private bar = div("pdf-bar");
  private now = div("pdf-now");

  /**
   * `scroller` is what scrolls the pages: null when they are part of the page itself. `covered` says how much of the
   * top of the screen is under something, such as controls that stay put.
   */
  constructor(private box: HTMLElement, private doc: PdfDoc, private scroller: HTMLElement | null, private covered: () => number = () => 0) {
    this.bar.hidden = this.now.hidden = true;
    this.watch = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const i = this.sheets.findIndex((s) => s.el === e.target);
        const s = this.sheets[i];
        if (!s) continue;
        s.near = e.isIntersecting;
        if (s.near) void this.draw(i);
        else if (s.drawn) {
          s.el.querySelector("canvas")?.remove();
          s.drawn = 0;
        }
      }
    }, { root: scroller, rootMargin: "120% 0px" });
    this.resize = new ResizeObserver(() => this.redrawSoon());
  }

  /** Puts the pages in the box. */
  async show(): Promise<void> {
    const vp = (await this.doc.getPage(1)).getViewport({ scale: 1 });
    if (this.closed) return;
    this.sheets = Array.from({ length: this.doc.numPages }, (_, i) => {
      const el = div("pdf-page");
      el.style.aspectRatio = `${vp.width} / ${vp.height}`; // its own shape is set when it's drawn
      el.setAttribute("role", "img");
      el.setAttribute("aria-label", `Page ${i + 1} of ${this.doc.numPages}`);
      return { el, near: false, drawn: 0, drawing: false };
    });
    this.box.replaceChildren(...this.sheets.map((s) => s.el));
    this.box.style.setProperty("--pdf-zoom", "1");
    for (const s of this.sheets) this.watch.observe(s.el);
    this.resize.observe(this.box);
  }

  private redrawSoon(): void {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.sheets.forEach((s, i) => !this.closed && s.near && void this.draw(i)), 200);
  }

  /** Draws onto a new canvas and then swaps it in, so a page never goes white while it is drawn sharper. */
  private async draw(i: number): Promise<void> {
    const s = this.sheets[i];
    const width = s.el.clientWidth;
    if (this.closed || s.drawing || !width || Math.abs(s.drawn - width) < 2) return;
    s.drawing = true;
    const canvas = document.createElement("canvas");
    try {
      await drawPage(this.doc, i + 1, canvas, Math.min(width, 1600));
      if (this.closed || !s.near) return;
      s.el.style.aspectRatio = `${canvas.width} / ${canvas.height}`;
      s.el.querySelector("canvas")?.remove();
      s.el.prepend(canvas);
      s.drawn = width;
    } catch {
      s.drawn = width; // a page that won't draw stays blank, without trying for ever
    } finally {
      s.drawing = false;
    }
    if (!this.closed && s.near && Math.abs(s.drawn - s.el.clientWidth) >= 2) void this.draw(i); // resized meanwhile
  }

  /** One step larger or smaller, keeping the place on the page. Returns the zoom, 1 being the full width. */
  zoom(step: 1 | -1 | 0): number {
    this.zoomAt = Math.max(0, Math.min(ZOOMS.length - 1, this.zoomAt + step));
    const el = this.scroller ?? document.scrollingElement!;
    const before = this.box.getBoundingClientRect();
    const top = this.scroller ? this.scroller.getBoundingClientRect().top : 0;
    const at = this.scroller ? this.scroller.scrollTop / Math.max(1, this.scroller.scrollHeight) : (top - before.top) / Math.max(1, before.height);
    this.box.style.setProperty("--pdf-zoom", String(ZOOMS[this.zoomAt]));
    if (this.scroller) this.scroller.scrollTop = at * this.scroller.scrollHeight;
    else if (at > 0) el.scrollBy({ top: this.box.getBoundingClientRect().top + at * this.box.getBoundingClientRect().height, behavior: "instant" });
    this.redrawSoon();
    return ZOOMS[this.zoomAt];
  }

  get canZoomIn(): boolean {
    return this.zoomAt < ZOOMS.length - 1;
  }
  get canZoomOut(): boolean {
    return this.zoomAt > 0;
  }

  /** Highlights a box (a bar, or a whole line). */
  mark(b: PageBox): void {
    const page = this.sheets[b.page - 1]?.el;
    if (!page) return;
    if (this.bar.parentElement !== page) page.append(this.bar, this.now);
    const pad = Math.min(0.012, (b.bottom - b.top) * 0.35);
    Object.assign(this.bar.style, { left: pct(b.left), width: pct(b.right - b.left), top: pct(b.top - pad), height: pct(b.bottom - b.top + 2 * pad) });
    Object.assign(this.now.style, { top: this.bar.style.top, height: this.bar.style.height });
    this.bar.hidden = false;
  }

  /** Moves the line to `x` (a fraction of the page's width) in the highlighted box, or hides it. Cheap: no layout. */
  moveTo(x: number | null): void {
    if (x === null) this.now.hidden = true;
    else {
      this.now.hidden = false;
      this.now.style.transform = `translateX(${(x * 100).toFixed(3)}%)`;
    }
  }

  unmark(): void {
    this.bar.hidden = this.now.hidden = true;
  }

  /** Scrolls so a box is in view with music after it to read ahead, but only when it isn't already. */
  reveal(b: PageBox): void {
    const page = this.sheets[b.page - 1]?.el;
    if (!page) return;
    const r = page.getBoundingClientRect();
    const view = this.scroller?.getBoundingClientRect() ?? { top: this.covered(), height: window.innerHeight - this.covered() };
    const top = r.top + b.top * r.height - view.top;
    const bottom = r.top + b.bottom * r.height - view.top;
    if (top < view.height * 0.04 || bottom > view.height * 0.7) (this.scroller ?? window).scrollBy({ top: top - view.height * 0.12, behavior: "smooth" });
    const box = this.box.getBoundingClientRect(); // zoomed in: sideways too
    const left = r.left + b.left * r.width - box.left;
    const right = r.left + b.right * r.width - box.left;
    if (this.box.scrollWidth > this.box.clientWidth && (left < 0 || right > box.width)) this.box.scrollBy({ left: left - 24, behavior: "smooth" });
  }

  /** The page under a point on the screen, and where on it, in fractions. */
  at(clientX: number, clientY: number): { page: number; x: number; y: number } | null {
    for (let i = 0; i < this.sheets.length; i++) {
      const r = this.sheets[i].el.getBoundingClientRect();
      if (clientY >= r.top && clientY <= r.bottom && clientX >= r.left && clientX <= r.right) return { page: i + 1, x: (clientX - r.left) / r.width, y: (clientY - r.top) / r.height };
    }
    return null;
  }

  /** Takes the pages away and frees the PDF. */
  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.watch.disconnect();
    this.resize.disconnect();
    void this.doc.loadingTask.destroy();
    this.box.replaceChildren();
    this.sheets = [];
  }
}

const pct = (v: number): string => `${(v * 100).toFixed(3)}%`;

function div(cls: string): HTMLElement {
  const e = document.createElement("div");
  e.className = cls;
  return e;
}
