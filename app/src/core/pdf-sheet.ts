/**
 * A score's own PDF in place of its drawn notes, with the bar that is playing highlighted on it and, if wanted, the
 * MusicXML's notes over the print. The sound and everything else still come from the MusicXML; this only shows where it is
 * on the page. Used by the alpha practice screen and by Both in the Review window; loaded the first time either shows a PDF.
 */
import { measureAt } from "./tap";
import { openDoc, type PdfDoc } from "./pdf";
import { PdfPages } from "./pdf-pages";
import type { BarPlace } from "./pdf-follow/match";
import type { PageNotes } from "./pdf-follow/match-all";
import type { TapPlace } from "./pdf-follow/place-notes";
import { followed } from "./pdf-follow/part-pages";
import { PageReader, type Stretch } from "./pdf-follow/read-bars";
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
  kept?: (page: number) => Stretch[]; // where the music is, when only a part of the PDF was converted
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
  private reader: PageReader | null = null;
  private from: PdfSource | null = null;
  private stale = new Set<number>(); // pages whose notes were edited and aren't drawn again yet
  private picked: number | null = null; // the note chosen to edit
  private ring: HTMLElement | null = null;
  private turn = 0; // bumped by each new version of the score, so a match of an earlier one can't replace it

  /**
   * `say` tells the player how it's going; `covered` is how much of the top of the screen the controls take. With `scrolls`,
   * the box scrolls by itself instead of being part of the page. With `changes`, the score may change (see rescore), so
   * what was read of the pages is kept in memory until close().
   */
  constructor(private box: HTMLElement, private score: PdfScore, private say: (text: string) => void, private covered: () => number, private how: { scrolls?: boolean; changes?: boolean } = {}) {}

  async open(from: PdfSource): Promise<void> {
    from.data ??= await from.load();
    if (this.closed) return;
    const doc = await openDoc(new Uint8Array(from.data.slice(0))); // pdf.js takes over what it is given
    if (this.closed) return void doc.loadingTask.destroy();
    this.pages = new PdfPages(this.box, doc, this.how.scrolls ? this.box : null, this.covered);
    await this.pages.show();
    if (this.closed) return;
    this.from = from;
    if (from.places && from.notes) {
      this.gotBars(from.places);
      this.gotNotes(from.notes);
    } else {
      this.reader = new PageReader(doc, followed(this.score.doc).pages, from.kept);
      void this.find();
    }
  }

  /** The score has changed: its bars and notes are matched to the pages again, which needn't be read again. */
  rescore(score: PdfScore): void {
    this.score = score;
    if (!this.reader) return; // not open yet: it starts with this one
    this.notes = null; // what is drawn no longer says which note is which
    this.turn++;
    void this.find();
  }

  /**
   * A note on `page` was edited, with the bars as they were: only that page's notes are placed again. `at` is the edited
   * (or added, or deleted) note's place in the file and `more` how many notes the file now has more or less from there on.
   */
  async renote(score: PdfScore, page: number, at: number, more: number): Promise<void> {
    const { reader, notes } = this;
    if (!reader || !notes) return this.rescore(score); // still being matched: that starts again with this score
    this.score = score;
    this.stale.add(page);
    if (more) for (const on of notes) for (const s of [...on.spots, ...on.rests]) if (more > 0 ? s.note >= at : s.note > at) s.note += more;
    const turn = ++this.turn;
    const old = () => this.closed || turn !== this.turn;
    try {
      const fresh = await reader.renote(await scoreNotes(followed(score.doc).doc), [...this.stale], old);
      if (old() || !fresh) return;
      for (const [n, on] of fresh) {
        notes[n - 1] = on;
        this.box.children[n - 1]?.querySelector(".pdf-notes")?.remove();
        if (this.withNotes) this.drawPage(n - 1);
      }
      this.stale.clear();
      this.report();
      this.pick(this.picked);
    } catch (e) {
      if (!old()) this.say(`Couldn't draw the edited notes: ${(e as Error).message}`);
    }
  }

  /** Whether some bars couldn't be placed for certain. */
  get unsure(): boolean {
    return this.places.some((p) => !p?.sure);
  }

  /** Whether the notes are on the pages, so they can be edited. */
  get hasNotes(): boolean {
    return !!this.notes?.some((on) => on.spots.length || on.rests.length);
  }

  /** The note or rest nearest to a point on the screen, and its page, or null when none is close. */
  noteUnder(clientX: number, clientY: number): { note: number; page: number } | null {
    const p = this.pages?.at(clientX, clientY);
    const on = p && this.notes?.[p.page - 1];
    const page = p && (this.box.children[p.page - 1] as HTMLElement).getBoundingClientRect();
    if (!on || !page) return null;
    let best: { note: number; page: number } | null = null;
    let near = Infinity;
    for (const s of [...on.spots, ...on.rests]) {
      const away = Math.hypot((s.x - p.x) * page.width, (s.y - p.y) * page.height);
      if (away < near && away <= Math.max(22, s.size * page.width * 3)) [near, best] = [away, { note: s.note, page: p.page }];
    }
    return best;
  }

  /** Where a note is drawn, or null: how far across which page, and whether the print has it there. */
  spotOf(note: number): { page: number; x: number; onPage: boolean } | null {
    for (const [i, on] of (this.notes ?? []).entries()) {
      const s = on.spots.find((q) => q.note === note);
      const rest = on.rests.find((q) => q.note === note);
      if (s || rest) return { page: i + 1, x: (s ?? rest)!.x, onPage: s?.onPage ?? true };
    }
    return null;
  }

  /** Where a bar (from 0) is. Not `sure`: only which line of music it is on, or not even that (null). */
  placeOf(bar: number): BarPlace | null {
    return this.places[bar] ?? null;
  }

  /** The bar under a point on the screen, a guess where it isn't sure. */
  barUnder(clientX: number, clientY: number): number | null {
    const p = this.pages?.at(clientX, clientY);
    return p ? barAt(this.places, p.page, p.x, p.y) : null;
  }

  /** What is printed under a point on the screen, for adding the note there. */
  async printUnder(clientX: number, clientY: number): Promise<TapPlace | null> {
    const p = this.pages?.at(clientX, clientY);
    return p && this.reader ? this.reader.tap(p.page, p.x, p.y) : null;
  }

  /** Highlights a bar whose notes aren't drawn (its line, where that is all that's known). */
  pickBar(bar: number | null, show = false): void {
    const place = bar === null ? null : this.places[bar];
    if (!place) return this.pages?.unmark();
    this.bar = null;
    this.pages?.mark(place);
    this.pages?.moveTo(null);
    if (show) this.pages?.reveal(place);
  }

  /** Puts the ring around a note, or takes it away. A note that isn't drawn has none. With `show`, scrolls to it. */
  pick(note: number | null, show = false): void {
    this.picked = note;
    this.ring?.remove();
    if (note === null) return;
    this.notes?.forEach((on, i) => {
      const s = on.spots.find((q) => q.note === note) ?? on.rests.find((q) => q.note === note);
      const page = this.box.children[i] as HTMLElement | undefined;
      if (!s || !page) return;
      this.ring ??= Object.assign(document.createElement("div"), { className: "pdf-pick" });
      Object.assign(this.ring.style, { left: `${s.x * 100}%`, top: `${s.y * 100}%`, width: `${s.size * 440}%` });
      page.append(this.ring);
      const high = (s.size * page.clientWidth) / Math.max(1, page.clientHeight);
      if (show) this.pages?.reveal({ page: i + 1, left: s.x - 4 * s.size, right: s.x + 4 * s.size, top: s.y - 5 * high, bottom: s.y + 5 * high });
    });
  }

  /** How far apart two staff lines are on the screen, in pixels: whether a finger can hit a note. 0 when not known. */
  get lineGap(): number {
    const page = this.notes?.findIndex((on) => on.spots.length) ?? -1;
    return page < 0 ? 0 : this.notes![page].spots[0].size * (this.box.children[page] as HTMLElement).clientWidth;
  }

  private async find(): Promise<void> {
    const { reader, turn, from } = this;
    if (!reader || !from) return;
    const old = () => this.closed || turn !== this.turn;
    try {
      this.say(`Finding the bars on the PDF…${this.box.children.length > 15 ? " A long full score can take a minute." : ""}`);
      const { doc } = followed(this.score.doc);
      const notes = await reader.match(scoreBars(doc), await scoreNotes(doc), old, (places) => this.gotBars((from.places = places)));
      if (old() || !notes) return;
      this.gotNotes((from.notes = notes));
      if (!this.how.changes) {
        reader.close();
        this.reader = null;
      }
    } catch (e) {
      if (!old()) this.say(`Couldn't find the bars on the PDF: ${(e as Error).message}`);
    }
  }

  private gotBars(places: (BarPlace | null)[]): void {
    this.places = places;
    this.notes = null;
    this.box.dataset.bars = String(places.filter(Boolean).length);
    this.report();
    if (this.beat !== null) this.show(this.beat);
  }

  private gotNotes(notes: PageNotes[]): void {
    this.notes = notes;
    this.box.querySelectorAll(".pdf-notes").forEach((n) => n.remove());
    this.stale.clear();
    if (this.withNotes) this.drawNotes();
    this.pick(this.picked);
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
      this.notes?.forEach((_, i) => this.drawPage(i));
    this.report();
  }

  private drawPage(i: number): void {
    const on = this.notes![i];
    const page = this.box.children[i] as HTMLElement;
    const [w, h] = page.style.aspectRatio.split("/").map(Number); // not measured: the pages may be out of sight just now
    if (on.spots.length) page.append(noteDrawing(on, w / h));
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
    this.reader?.close();
    this.pages?.close();
    this.box.classList.remove("with-notes");
    delete this.box.dataset.bars;
  }
}
