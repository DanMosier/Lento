/**
 * Practice's PDF view: the piece's own PDF in place of the drawn notes, with the bar that is playing highlighted on it.
 * The sound, tempo, loops and recording all still come from the MusicXML; this only shows where they are on the page.
 * Loaded the first time a PDF is shown.
 */
import { measureAt } from "../core/tap";
import { openDoc, type PdfDoc } from "../core/pdf";
import { PdfPages } from "../core/pdf-pages";
import type { BarPlace } from "./pdf-follow/match";
import type { PageNotes } from "./pdf-follow/match-all";
import { followed } from "./pdf-follow/part-pages";
import { readPdf } from "./pdf-follow/read-bars";
import { scoreBars } from "./pdf-follow/score-bars";
import { scoreNotes } from "./pdf-follow/score-notes";
import { noteDrawing } from "./note-overlay";

/** Where a beat is: the bar (or multi-bar rest, or line) to highlight, and how far across the page the music is. */
export function spotAt(places: (BarPlace | null)[], starts: number[], end: number, beat: number): { place: BarPlace; x: number | null } | null {
  const bar = measureAt(starts, beat);
  const place = places[bar];
  if (!place) return null;
  if (!place.sure) return { place, x: null }; // only the line is known
  const from = starts[place.first];
  const to = starts[place.first + place.count] ?? end;
  const part = to > from ? Math.max(0, Math.min(1, (beat - from) / (to - from))) : 0;
  const left = place.left + place.lead;
  return { place, x: left + (place.right - left) * part };
}

/** The bar under a point on a page, or null when it isn't on (or just above or below) a line of music. */
export function barAt(places: (BarPlace | null)[], page: number, x: number, y: number): number | null {
  let line = -1;
  let near = Infinity;
  for (const p of places) {
    if (!p || p.page !== page) continue;
    const away = Math.max(p.top - y, y - p.bottom, 0);
    if (away < near && away <= Math.max(0.03, (p.bottom - p.top) * 0.8)) [near, line] = [away, p.line];
  }
  if (line < 0) return null;
  const on = places.flatMap((p, i) => (p?.line === line ? [{ p, i }] : []));
  const sure = on.filter(({ p }) => p.sure);
  if (sure.length) return sure.reduce((a, b) => (gap(b.p, x) < gap(a.p, x) ? b : a)).i;
  const { left, right } = on[0].p; // only the line is known: guess by how far along it is
  return on[Math.max(0, Math.min(on.length - 1, Math.floor(((x - left) / (right - left)) * on.length)))].i;
}

const gap = (p: BarPlace, x: number): number => Math.max(p.left - x, x - p.right, 0);

/** A score's PDF. What was downloaded and worked out is kept, so going back and forth between it and the notes is quick. */
export interface PdfSource {
  load: () => Promise<ArrayBuffer>;
  data?: ArrayBuffer;
  places?: (BarPlace | null)[];
  notes?: PageNotes[]; // by page
}

export interface PdfScore {
  doc: Document; // the whole MusicXML
  starts: number[]; // the beat each bar starts on
  end: number; // the beat the last one ends on
}

export class PdfSheet {
  private pages: PdfPages | null = null;
  private places: (BarPlace | null)[] = [];
  private closed = false;
  private bar: BarPlace | null = null;
  private beat: number | null = null;
  private notes: PageNotes[] | null = null;
  private withNotes = false;

  /** `say` tells the player how it's going; `covered` is how much of the top of the screen the controls take. */
  constructor(private box: HTMLElement, private score: PdfScore, private say: (text: string) => void, private covered: () => number) {}

  async open(from: PdfSource): Promise<void> {
    from.data ??= await from.load();
    if (this.closed) return;
    const doc = await openDoc(new Uint8Array(from.data.slice(0))); // pdf.js takes over what it is given
    if (this.closed) return void doc.loadingTask.destroy();
    this.pages = new PdfPages(this.box, doc, null, this.covered);
    await this.pages.show();
    if (!this.closed) void this.find(doc, from);
  }

  private async find(doc: PdfDoc, from: PdfSource): Promise<void> {
    const onBars = (places: (BarPlace | null)[]) => {
      this.places = from.places = places;
      this.box.dataset.bars = String(places.filter(Boolean).length);
      this.report();
      if (this.beat !== null) this.show(this.beat);
    };
    try {
      if (from.places && from.notes) onBars(from.places);
      else {
        this.say("Finding the bars on the PDF…");
        const own = followed(this.score.doc);
        from.notes = (await readPdf(doc, own.pages, scoreBars(own.doc), await scoreNotes(own.doc), () => this.closed, onBars)) ?? undefined;
      }
      if (this.closed || !from.notes) return;
      this.notes = from.notes;
      if (this.withNotes) this.drawNotes();
    } catch (e) {
      if (!this.closed) this.say(`Couldn't find the bars on the PDF: ${(e as Error).message}`);
    }
  }

  private report(): void {
    const { places, notes } = this;
    if (!places.length) return this.say("Couldn't match this PDF to the score, so it can't follow along. You can still play and read.");
    const unsure = places.some((p) => !p?.sure);
    if (this.withNotes && notes) {
      const all = notes.flatMap((n) => n.spots);
      const missing = all.filter((s) => !s.onPage).length;
      this.say((missing ? `${missing} of ${all.length} notes are circled: the PDF seems to have something else there.` : `All ${all.length} notes are on the PDF.`) + (unsure ? " Bars that are hard to make out have no notes drawn." : ""));
    } else this.say(unsure ? "Ready. Where a bar is hard to make out on the PDF, the whole line is highlighted." : "Ready. Press Play, or tap a bar to play from it.");
  }

  /** Shows where `beat` is. Called on every frame while playing. */
  show(beat: number): void {
    this.beat = beat;
    const at = spotAt(this.places, this.score.starts, this.score.end, beat);
    if (!at) return; // a bar that isn't on the PDF: stay on the last one
    const was = this.bar;
    if (!was || was.page !== at.place.page || was.line !== at.place.line || was.left !== at.place.left) {
      this.bar = at.place;
      this.pages?.mark(at.place);
      if (!was || was.line !== at.place.line || at.place.left < was.left) this.pages?.reveal(at.place);
      else if (this.pages?.canZoomOut) this.pages.reveal(at.place);
    }
    this.pages?.moveTo(at.x);
  }

  /** Shows the MusicXML's notes over the pages, or takes them away. */
  showNotes(on: boolean): void {
    this.withNotes = on;
    this.box.classList.toggle("with-notes", on);
    if (on && this.notes) this.drawNotes();
    else if (this.places.length) this.report();
  }

  private drawNotes(): void {
    if (!this.box.querySelector(".pdf-notes"))
      this.notes?.forEach((on, i) => {
        const page = this.box.children[i];
        const r = page.getBoundingClientRect();
        if (on.spots.length) page.append(noteDrawing(on, r.width / Math.max(1, r.height)));
      });
    this.report();
  }

  /** Writes how far it is through a rest above the highlight ("" for nothing). */
  count(text: string): void {
    const bar = this.box.querySelector<HTMLElement>(".pdf-bar");
    if (bar && (bar.dataset.count ?? "") !== text) bar.dataset.count = text;
  }

  hide(): void {
    this.count("");
    this.beat = null;
    this.bar = null;
    this.pages?.unmark();
  }

  /** The beat the bar under a tap starts on. */
  beatUnder(clientX: number, clientY: number): number | null {
    const p = this.pages?.at(clientX, clientY);
    const bar = p ? barAt(this.places, p.page, p.x, p.y) : null;
    return bar === null ? null : (this.score.starts[bar] ?? null);
  }

  zoom(step: 1 | -1): void {
    this.pages?.zoom(step);
  }
  get canZoomIn(): boolean {
    return !!this.pages?.canZoomIn;
  }
  get canZoomOut(): boolean {
    return !!this.pages?.canZoomOut;
  }

  close(): void {
    this.closed = true;
    this.pages?.close();
    this.box.classList.remove("with-notes");
    delete this.box.dataset.bars;
  }
}
