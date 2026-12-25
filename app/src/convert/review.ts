/**
 * The Review window: a converted score's PDF, its MusicXML, or both: the MusicXML's notes drawn over the PDF
 * (core/pdf-sheet.ts, as in the alpha practice screen), to see where the two differ. With quick
 * fixes for the clef, key, time signature and instrument, and in Both for single notes (note-edit.ts), a Play button to listen to it (see review-play.ts), then
 * Approve or Reject.
 *
 * Loaded only when a review is opened, with the score renderer, so it costs nothing at startup. On its own the PDF is
 * shown by Google Drive's viewer; it is downloaded and drawn here only for Both.
 */
import type { OpenSheetMusicDisplay } from "opensheetmusicdisplay";
import { $, store } from "../core/app";
import { library, libraryChanged, reconvertHere, reviewedHere } from "../core/library/connection";
import { openPieceFolder } from "../core/library/library";
import { flatOut, type LibraryFile, type Piece } from "../core/library/model";
import { lastPc } from "../core/pc";
import { guardRenderer, skippedNote, takeSkipped } from "../core/osmd-safety";
import { awakeWhileOpen } from "../core/keep-awake";
import { timed } from "../core/perf";
import { beatAt, beatPlaces, type BeatPlace } from "../core/tap";
import { holdSettings } from "../core/hold-settings";
import type { PdfScore, PdfSheet, PdfSource } from "../core/pdf-sheet";
import { DEFAULT_TEMPO, listParts, parseScore, scoreText } from "../core/score";
import { cropOf, openCrop } from "../import/crop";
import { cropName, keptOn, spansOf } from "../split/crop-note";
import { REJECT_NOTE, saveVerdict } from "./verdict";
import { addNote, firstNoteOf, noteCount, noteInfo } from "./note-edit";
import { openPanel, showAdding, showNote, tell, type Edit } from "./note-panel";
import { barPage, CLEFS, hasTwoStaves, INSTRUMENTS, KEYS, measureCount, measureNumber, pageXml, serialize, setClef, setInstrument, setKey, setTempo, setTime, splitPart, staves, tempoAt, unknownParts, warnings, type Clef } from "./fixes";

export interface ReviewItem {
  piece: Piece;
  pdf: LibraryFile | null; // null for MusicXML with no PDF beside it
  xml: LibraryFile;
}

const ui = {
  dialog: $<HTMLDialogElement>("rv"),
  prev: $<HTMLButtonElement>("rv-prev"),
  next: $<HTMLButtonElement>("rv-next"),
  close: $<HTMLButtonElement>("rv-close"),
  name: $("rv-name"),
  sub: $("rv-sub"),
  found: $("rv-found"), // what the converter found or repaired, from its quality report
  panes: $("rv-panes"),
  pdf: $<HTMLIFrameElement>("rv-pdf"), // replaced by a fresh frame for each PDF: see pdfFrame()
  pdfMsg: $("rv-pdf-msg"),
  xml: $("rv-xml"),
  xmlMsg: $("rv-xml-msg"),
  over: $("rv-over-pages"), // Both: the MusicXML's notes over the PDF
  overNote: $("rv-over-note"),
  overColor: $<HTMLInputElement>("rv-over-color"),
  overFade: $<HTMLInputElement>("rv-over-fade"),
  overIn: $<HTMLButtonElement>("rv-over-in"),
  overOut: $<HTMLButtonElement>("rv-over-out"),
  bars: $("rv-bars"),
  barsLabel: $("rv-bars-label"),
  barsPrev: $<HTMLButtonElement>("rv-bars-prev"),
  barsNext: $<HTMLButtonElement>("rv-bars-next"),
  fix: $<HTMLDetailsElement>("rv-fix"),
  fixCount: $("rv-fix-count"),
  warn: $<HTMLUListElement>("rv-warn"),
  ask: $("rv-ask"),
  staff: $<HTMLSelectElement>("rv-staff"),
  from: $<HTMLInputElement>("rv-from"),
  inst: $<HTMLSelectElement>("rv-inst"),
  clef: $<HTMLSelectElement>("rv-clef"),
  move: $<HTMLInputElement>("rv-move"),
  key: $<HTMLSelectElement>("rv-key"),
  beats: $<HTMLInputElement>("rv-beats"),
  beatType: $<HTMLSelectElement>("rv-beat-type"),
  undo: $<HTMLButtonElement>("rv-undo"),
  changes: $<HTMLUListElement>("rv-changes"),
  note: $<HTMLInputElement>("rv-note"),
  edit: $<HTMLButtonElement>("rv-edit"),
  drive: $<HTMLButtonElement>("rv-drive"),
  crop: $<HTMLButtonElement>("rv-crop"),
  flat: $<HTMLButtonElement>("rv-flat"),
  soundslice: $<HTMLButtonElement>("rv-soundslice"),
  reject: $<HTMLButtonElement>("rv-reject"),
  approve: $<HTMLButtonElement>("rv-approve"),
  status: $("rv-status"),
  play: $<HTMLButtonElement>("rv-play"),
  playFrom: $<HTMLInputElement>("rv-play-from"),
  speed: $<HTMLSelectElement>("rv-speed"),
  playAt: $("rv-play-at"),
  tempo: $<HTMLInputElement>("rv-tempo"),
  tempoNote: $("rv-tempo-note"),
  pdfTab: $<HTMLButtonElement>("rv-pdf-tab"),
  full: $<HTMLButtonElement>("rv-full"),
  fullExit: $<HTMLButtonElement>("rv-full-exit"),
  fullPlay: $<HTMLButtonElement>("rv-full-play"),
  fullPdf: $<HTMLButtonElement>("rv-full-pdf"),
  zoomIn: $<HTMLButtonElement>("rv-zoom-in"),
  zoomOut: $<HTMLButtonElement>("rv-zoom-out"),
  edNotes: $<HTMLButtonElement>("rv-ed-go"),
  fullEdit: $<HTMLButtonElement>("rv-full-edit"),
  more: $<HTMLButtonElement>("rv-more"),
  bottom: document.querySelector<HTMLElement>("#rv .rv-bottom")!,
};

let items: ReviewItem[] = [];
let at = 0;
let doc: Document | null = null; // the MusicXML being reviewed, with any fixes made so far
/** The score before a fix, for Undo. `at`: where a single note was edited, so only its page is drawn again. */
interface Before {
  xml: string;
  at?: { note: number; page: number; changed: number; bars: boolean }; // `changed`: the note that was edited, added or deleted. `bars`: a bar was added or taken out, so all is matched again
}
let history: Before[] = [];
let changes: string[] = [];
let discardArmed = false; // a second press of Close/Next/Previous throws unsaved fixes away
let onDone: (name: string, status: string) => void = () => {};
let osmd: OpenSheetMusicDisplay | null = null;
let shown = 0; // which score is on screen, so a slow load of an earlier one can't replace it
let page = 0; // which group of bars is drawn
let pageFirst = 0; // index of the first bar drawn
let tapPlaces: BeatPlace[] | null = null; // where the drawn notes are, found on the first tap after a draw
let version = 0; // bumped by each fix, Undo and newly opened score
let drawing = 0; // bumped by each draw, so a slower earlier one can't replace a newer one
let pdfUrl: string | null = null; // the PDF in Google Drive's viewer, for opening in a new tab
let zoomBy = Math.max(0.5, Math.min(2.5, Number(store.get<number>("reviewZoom")) || 1)); // the + and − buttons in full screen

/**
 * Shows a PDF in a new frame rather than changing the old frame's address: changing it would add entries to the
 * app's history, and the Home button and the phone's Back button would then step through the PDF viewer instead.
 */
function pdfFrame(src: string | null): void {
  const frame = ui.pdf.cloneNode(false) as HTMLIFrameElement;
  frame.removeAttribute("src");
  if (src) frame.src = src;
  ui.pdf.replaceWith(frame);
  ui.pdf = frame;
}

/** A phone, upright or on its side. */
const phone = () => window.matchMedia("(max-width: 760px), (max-height: 500px)").matches;

/**
 * Bars drawn at a time. Drawing is slow and blocks the page: a 1,700-bar sonata took 92 s to draw whole on a desktop,
 * well under a second for 24 of its bars given to the renderer on their own (see pageXml).
 */
const pageBars = () => (phone() ? 12 : 24);

function status(text: string, kind: "info" | "error" = "info"): void {
  ui.status.textContent = text;
  ui.status.dataset.kind = kind;
  if (editing) tell(text);
}

function show(mode: string, remember = false): void {
  if (mode !== "both") setEditing(false);
  ui.panes.dataset.show = mode;
  if (remember) store.set("reviewShow", mode);
  for (const b of ui.dialog.querySelectorAll<HTMLButtonElement>(".rv-show button")) b.setAttribute("aria-pressed", String(b.dataset.show === mode));
  void draw();
}

async function renderer(): Promise<OpenSheetMusicDisplay> {
  const m = await import("opensheetmusicdisplay");
  if (osmd) return osmd; // looked at after the wait: two draws asked for at once must share one
  guardRenderer(m as unknown as Record<string, unknown>);
  osmd = new m.OpenSheetMusicDisplay(ui.xml, { autoResize: false, backend: "svg", drawTitle: true, drawPartNames: true, drawingParameters: "compacttight", disableCursor: true });
  return osmd;
}

const baseZoom = () => (phone() ? 0.55 : 0.85);

/** Lays the drawn bars out again, at a new size or for a new width, without loading them again. */
function relayout(): void {
  if (!osmd || !doc || drawing === 0 || ui.panes.dataset.show !== "xml") return;
  try {
    osmd.zoom = baseZoom() * zoomBy;
    osmd.render();
    tapPlaces = null;
  } catch {
    void draw();
  }
}

function zoom(by: number): void {
  if (ui.panes.dataset.show === "both") return zoomOver(by > 1 ? 1 : -1);
  zoomBy = Math.max(0.5, Math.min(2.5, Math.round(zoomBy * by * 100) / 100));
  store.set("reviewZoom", zoomBy);
  relayout();
}

/** Full screen: only the score, with a small bar to play, zoom, open the PDF in a new tab, or come back. */
function setFull(on: boolean): void {
  if (on) ui.dialog.dataset.full = "";
  else delete ui.dialog.dataset.full;
  ui.full.setAttribute("aria-pressed", String(on));
  relayout();
}

/** Opens the PDF in Google Drive's viewer in a new browser tab, where it can be zoomed and scrolled freely. */
function openPdfTab(): void {
  if (!pdfUrl) return status(items[at]?.pdf ? "The PDF is still loading." : "There's no PDF beside this score.", "error");
  const w = window.open(pdfUrl, "_blank");
  if (w) w.opener = null; // the new tab can't reach back into the app
  else status("Your browser blocked the new tab. Allow pop-ups for Lento, or use PDF above.", "error");
}

// ---- Both: the MusicXML's notes over the PDF ----

let sheet: PdfSheet | null = null;
let sheetHas = -1; // the version of the score it shows
let sheetFrame = 0;

/** What the overlay needs of the score: where its bars start, as review-play.ts counts them. */
function overScore(d: Document): PdfScore {
  const holds = holdSettings();
  for (const p of listParts(d))
    try {
      const s = parseScore(d, p.id, undefined, holds);
      if (s.notes.length) return { doc: d, starts: s.measureStarts, end: s.totalBeats };
    } catch {
      /* a part that can't be read stays silent */
    }
  return { doc: d, starts: [], end: 0 };
}

function sheetSays(text: string): void {
  ui.overNote.textContent = text;
  if (editing) markUndrawn(); // lined up again: the chosen note may be drawn now, or not any more
}

/** Shows the score, as fixed so far, over its PDF. The first time, the PDF is downloaded and its pages read. */
async function drawOver(): Promise<void> {
  const it = items[at];
  const lib = library();
  if (!doc || !it || !lib) return;
  if (!it.pdf) {
    ui.overNote.textContent = "There's no PDF beside this score. Press MusicXML to see its notes.";
    return;
  }
  if (sheetHas === version) return;
  sheetHas = version;
  if (sheet) return sheet.rescore(overScore(doc)); // a fix: the pages needn't be read again
  const mine = shown;
  const { piece, pdf } = it;
  ui.overNote.textContent = "Loading the PDF…";
  let opened: PdfSheet | null = null;
  try {
    const { PdfSheet } = await import("../core/pdf-sheet");
    if (mine !== shown || sheet || !doc) return;
    sheetHas = version; // a fix made while the code loaded is in it
    opened = sheet = new PdfSheet(ui.over, overScore(doc), sheetSays, () => 0, { scrolls: true, changes: true });
    opened.showNotes(true);
    overButtons();
    const from: PdfSource = { load: () => lib.downloadPdf(piece, pdf) };
    if (cropOf(pdf)) {
      const spans = spansOf(await lib.readSidecar(piece.id, cropName(pdf.name)).catch(() => null));
      if (spans) from.kept = (page) => keptOn(spans, page);
    }
    await opened.open(from);
  } catch (e) {
    if (mine !== shown || (opened && opened !== sheet)) return;
    closeOver();
    ui.overNote.textContent = `Couldn't show the PDF: ${(e as Error).message}`;
  }
  overButtons();
}

function closeOver(): void {
  setEditing(false);
  sheet?.close();
  sheet = null;
  sheetHas = -1;
  ui.overNote.textContent = "";
  overButtons();
}

function overButtons(): void {
  ui.edNotes.disabled = ui.fullEdit.disabled = !sheet || !items[at] || !canFix(items[at]);
  ui.overIn.disabled = !sheet?.canZoomIn;
  ui.overOut.disabled = !sheet?.canZoomOut;
}

function zoomOver(step: 1 | -1): void {
  sheet?.zoom(step);
  overButtons();
}

// ---- editing notes on the PDF ----

let editing = false;
let chosen: { note: number; page: number } | null = null;
let edited = false; // since Edit notes was pressed
let steppedIn = 0; // how many zoom steps editing took in, to step out again after it

function setEditing(on: boolean): void {
  if (on === editing) return;
  if (on && !sheet?.hasNotes) return status("The notes aren't on the PDF yet. Wait until they are drawn, then press Edit notes again.", "error");
  editing = on;
  if (on) edited = false;
  ui.dialog.toggleAttribute("data-edit", on);
  for (const b of [ui.edNotes, ui.fullEdit]) b.setAttribute("aria-pressed", String(on));
  openPanel(on ? { edit: editNote, beside: stepTo, undo, adding: () => setAdding(!adding) } : null);
  clearTimeout(relining);
  setAdding(false);
  tell("");
  choose(null);
  if (on) {
    // on a phone the notes are too small for a finger at first
    for (steppedIn = 0; sheet!.lineGap < 6 && sheet!.canZoomIn; steppedIn++) sheet!.zoom(1);
  } else for (; steppedIn > 0; steppedIn--) sheet?.zoom(-1);
  overButtons();
}

/** Done: with notes put right, bars that couldn't be found on the PDF may be now, so those are looked for again. */
function doneEditing(): void {
  setEditing(false);
  if (!sheet?.hasNotes || !edited || !sheet?.unsure) return;
  sheetHas = -1;
  void draw();
}

/** Chooses the note to edit. Play then starts from its bar. */
function choose(to: typeof chosen, show = false, fresh = true): void {
  chosen = to;
  sheet?.pick(to?.note ?? null, show);
  const info = to && doc ? noteInfo(doc, to.note) : null;
  if (fresh) markUndrawn(show);
  if (info) {
    ui.playFrom.value = String(info.bar);
    showTempo();
  }
  if (editing) showNote(info, history.length > 0);
}

/** Highlights the chosen note's bar (or its line, where that is all that's known) when the note itself isn't drawn. */
function markUndrawn(show = false): void {
  if (playback?.isPlaying() || !doc) return;
  sheet?.pickBar(chosen && sheet.hasNotes && !sheet.spotOf(chosen.note) ? noteInfo(doc, chosen.note).bar - 1 : null, show);
}

/** The note at a place in the file, on whichever page it is. */
const noteOn = (note: number): { note: number; page: number } => ({ note, page: sheet?.spotOf(note)?.page ?? (doc && sheet?.placeOf(noteInfo(doc, note).bar - 1)?.page) ?? chosen?.page ?? 1 });

/** The note before or after the chosen one, also where the overlay couldn't draw it. */
function stepTo(step: 1 | -1): void {
  if (!doc) return;
  const to = chosen ? chosen.note + step : 0;
  if (to >= 0 && to < noteCount(doc)) choose(noteOn(to), true);
}

let adding = false; // a tap adds the note printed there

function setAdding(on: boolean): void {
  adding = on;
  ui.dialog.toggleAttribute("data-adding", on);
  showAdding(on);
  tell(on ? "Tap each missing note on the PDF. Press Add note again to stop." : "");
}

const WAIT = "Still lining the notes up with the PDF. Try again in a moment.";

/** A tap while editing: chooses the note there, or adds the one printed there. */
async function tapped(e: MouseEvent): Promise<void> {
  if (!sheet || !doc) return;
  if (!sheet.hasNotes) return tell(WAIT);
  const under = sheet.noteUnder(e.clientX, e.clientY);
  if (!adding) {
    if (under) {
      tell("");
      return choose(under);
    }
    const bar = sheet.barUnder(e.clientX, e.clientY);
    const note = bar === null ? null : firstNoteOf(doc, bar, chosen?.note ?? null);
    if (note === null) return tell("There's no note there to choose.");
    choose(noteOn(note));
    return tell(sheet.spotOf(note) ? "" : "The notes of this bar aren't drawn, because it couldn't be found for certain. ‹ and › step through them.");
  }
  const bar = sheet.barUnder(e.clientX, e.clientY);
  const was = version;
  const print = await sheet.printUnder(e.clientX, e.clientY);
  if (!sheet || !doc || was !== version || !adding) return;
  if (bar === null || !print) return tell("Tap on or close to the staff, where the missing note is printed.");
  let into = bar;
  let after: number | null = null;
  const own = chosen && noteInfo(doc, chosen.note).bar - 1;
  if (!sheet.placeOf(bar)?.sure || (own !== null && !sheet.placeOf(own))) {
    // which bar it is can only be told by the note that is chosen, such as the rest of a bar just added
    if (own === null || (sheet.placeOf(own) && sheet.placeOf(own)!.line !== sheet.placeOf(bar)?.line)) return tell("Lento isn't sure which bar that is. Turn Add note off, step to a note in that bar with ‹ and ›, then add the note after it.");
    into = own;
    after = chosen!.note;
  }
  const page = (sheet.placeOf(into) ?? sheet.placeOf(bar))!.page;
  const drawn = sheet;
  editNote((d) => addNote(d, { bar: into, staff: print.staff, step: print.step, hollow: print.hollow, x: print.x, gap: print.size, xOf: (n) => (after === null ? drawn.spotOf(n) : null), after }), { note: chosen?.note ?? 0, page });
}

let relining = 0;

/** An edited bar that couldn't be found on the PDF may be found now: looked for after a pause, not after every press. */
function relineSoon(bar: number): void {
  clearTimeout(relining);
  if (!sheet?.hasNotes || sheet.placeOf(bar)?.sure) return;
  const on = sheet;
  relining = window.setTimeout(() => on === sheet && doc && on.rescore(overScore(doc)), 2000);
}

function editNote(what: Edit, where = chosen): void {
  if (!doc || !where) return status("Tap a note on the PDF first.");
  const { note, page } = where;
  const had = noteCount(doc);
  const bars = measureCount(doc);
  const before = changes.length;
  let next: number | null = null;
  const at: NonNullable<Before["at"]> = { note, page, changed: note, bars: false };
  fix((d) => {
    const done = what(d, note);
    if (typeof done === "string") return done;
    next = at.changed = done.note;
    at.bars = measureCount(d) !== bars;
    return done.said;
  }, at);
  if (!doc || changes.length === before) return; // refused: the reason is in the status line
  edited = true;
  const now = noteCount(doc);
  const on = sheet;
  if (at.bars) on?.rescore(overScore(doc));
  else {
    void on?.renote(overScore(doc), page, at.changed, now - had).then(() => on === sheet && editing && markUndrawn());
    relineSoon(noteInfo(doc, next ?? Math.min(note, now - 1)).bar - 1);
  }
  choose(noteOn(next ?? Math.min(note, now - 1)), false, false); // after Delete, the one that took its place
  status(`${changes[changes.length - 1]}.`);
}

/** Keeps the bar that is playing highlighted on the PDF. */
function followOver(): void {
  cancelAnimationFrame(sheetFrame);
  const beat = playback?.nowBeat() ?? null;
  if (beat !== null && ui.panes.dataset.show === "both") sheet?.show(beat);
  if (playback?.isPlaying()) sheetFrame = requestAnimationFrame(followOver);
}

// the look chosen here, or else in the alpha practice screen
ui.overColor.value = store.get<string>("reviewColor") ?? store.get<string>("beta.pdfNotesColor") ?? ui.overColor.value;
ui.overFade.value = String(store.get<number>("reviewFade") ?? store.get<number>("beta.pdfFade") ?? 100);
function paintOver(): void {
  ui.over.style.setProperty("--pdf-notes", ui.overColor.value);
  ui.over.style.setProperty("--pdf-fade", String(Number(ui.overFade.value) / 100));
}
paintOver();
ui.overColor.addEventListener("input", paintOver);
ui.overFade.addEventListener("input", paintOver);
ui.overColor.addEventListener("change", () => store.set("reviewColor", ui.overColor.value));
ui.overFade.addEventListener("change", () => store.set("reviewFade", Number(ui.overFade.value)));
ui.overIn.addEventListener("click", () => zoomOver(1));
ui.overOut.addEventListener("click", () => zoomOver(-1));

/** Shows the score as fixed so far, in the way chosen: its own notes, or over the PDF. */
async function draw(): Promise<void> {
  const mode = ui.panes.dataset.show;
  if (mode === "both") return drawOver();
  if (mode === "xml") return drawXml();
}

/** Draws the MusicXML into its pane: the whole score, or one page of bars of a long one. */
async function drawXml(): Promise<void> {
  if (!doc) return;
  const mine = ++drawing;
  const score = shown;
  const d = doc;
  const o = await renderer();
  try {
    const count = measureCount(d);
    const p = barPage(count, pageBars(), page);
    page = p.page;
    ui.bars.hidden = p.pages === 1;
    ui.barsPrev.disabled = page === 0;
    ui.barsNext.disabled = page === p.pages - 1;
    ui.barsLabel.textContent = `Bars ${measureNumber(d, p.first)}–${measureNumber(d, p.last)} of ${measureNumber(d, count)}`;
    const drew = await timed("review-draw", async () => {
      await o.load(p.pages === 1 ? serialize(d) : pageXml(d, p.first, p.last));
      if (mine !== drawing || score !== shown) return false; // a newer page, fix or score is on its way
      o.setOptions({ drawTitle: page === 0 }); // the title only on the first page, to leave room for the bars
      o.zoom = baseZoom() * zoomBy;
      takeSkipped();
      o.render();
      return true;
    });
    if (!drew) return;
    pageFirst = p.pages === 1 ? 0 : p.first;
    tapPlaces = null; // drawn again: notes have moved
    ui.xml.parentElement?.scrollTo({ top: 0 });
    const left = skippedNote();
    ui.xmlMsg.hidden = !left;
    ui.xmlMsg.textContent = left ? `Drawn without some marks:${left}` : "";
  } catch (e) {
    ui.xmlMsg.hidden = false;
    ui.xmlMsg.textContent = `Couldn't draw this MusicXML: ${(e as Error).message}`;
  }
}

function fillStaffs(): void {
  if (!doc) return;
  const list = staves(doc);
  const before = ui.staff.value;
  ui.staff.replaceChildren(
    ...list.map((s) => {
      const clef = CLEFS.find((c) => c.id === s.clef)?.name ?? s.clef;
      return new Option(`${s.name}${s.staves > 1 ? ` (staff ${s.staff})` : ""}, ${clef.toLowerCase()} clef`, `${s.part}:${s.staff}`);
    }),
  );
  if (list.some((s) => `${s.part}:${s.staff}` === before)) ui.staff.value = before;
  ui.from.max = String(measureCount(doc));
  showStavesSplit();
  ui.warn.replaceChildren(...warnings(doc).map((w) => Object.assign(document.createElement("li"), { textContent: w })));
  ui.ask.replaceChildren(...unknownParts(doc).map((s) => askInstrument(s.part, s.name)));
  ui.changes.replaceChildren(...changes.map((c) => Object.assign(document.createElement("li"), { textContent: c })));
  ui.fixCount.textContent = changes.length ? ` (${changes.length} unsaved)` : "";
  ui.undo.disabled = !history.length;
  showTempo();
}

/** The play row's From m., as a measure position in the score. */
function playFromAt(): number {
  return doc ? Math.max(1, Math.min(measureCount(doc), Math.round(Number(ui.playFrom.value) || 1))) : 1;
}

/** Shows the tempo the score gives at the play row's From m., or the default playback uses when it gives none. */
function showTempo(): void {
  const bpm = doc ? tempoAt(doc, playFromAt()) : null;
  ui.tempo.value = doc ? String(bpm ?? DEFAULT_TEMPO) : "";
  ui.tempoNote.hidden = !doc || bpm != null;
  ui.tempo.disabled = !doc || !items[at] || !canFix(items[at]);
}

/** A new tempo typed in the play row: a fix from From m. on, which playback (restarted if it was playing) uses. */
function changeTempo(): void {
  if (!doc) return;
  const bpm = Math.round(Number(ui.tempo.value));
  const from = playFromAt();
  const now = tempoAt(doc, from);
  if (!(bpm >= 10 && bpm <= 500)) {
    status("Choose a tempo between 10 and 500 BPM.", "error");
    return showTempo();
  }
  if (bpm === now) return showTempo();
  const wasPlaying = !!playback?.isPlaying();
  const before = changes.length;
  void timed("review-tempo", () =>
    fix((d) => {
      const to = setTempo(d, from, bpm);
      return `Tempo ${bpm} BPM in measures ${measureNumber(d, from)}–${measureNumber(d, to)}`;
    }),
  );
  if (changes.length === before) return showTempo(); // refused: the reason is in the status line
  status(`${changes[changes.length - 1]}. Approve saves it; Undo is under Fix.`);
  if (wasPlaying) void togglePlay();
}

/** Applies one fix to the score, keeping the previous version for Undo, and redraws. */
function fix(what: (d: Document, from: number) => string, note?: Before["at"]): void {
  if (!doc) return;
  const from = Math.max(1, Math.min(measureCount(doc), Math.round(Number(ui.from.value) || 1)));
  const saved = serialize(doc);
  try {
    changes.push(what(doc, from));
    version++;
    history.push({ xml: saved, at: note });
    discardArmed = false;
    stopPlay();
    fillStaffs();
    status("");
    if (note) sheetHas = version; // the caller draws the one page
    else void draw();
  } catch (e) {
    doc = new DOMParser().parseFromString(saved, "application/xml");
    status((e as Error).message, "error");
  }
}

const QUICK = ["Violin", "Viola", "Cello", "Double Bass"]; // offered as buttons; the rest in a list

/** "Which instrument is Part 2?": the converter found no instrument name for this part, so it asks, not guesses. */
function askInstrument(part: string, name: string): HTMLElement {
  const box = document.createElement("div");
  box.className = "rv-q";
  const q = document.createElement("p");
  q.append("Which instrument is ", Object.assign(document.createElement("b"), { textContent: name }), "? No name was printed beside it.");
  const set = (to: string) =>
    fix((d) => {
      setInstrument(d, part, to);
      return `${name} is now ${to}`;
    });
  const buttons = QUICK.map((i) => {
    const b = Object.assign(document.createElement("button"), { type: "button", textContent: i });
    b.addEventListener("click", () => set(i));
    return b;
  });
  const other = document.createElement("select");
  other.setAttribute("aria-label", `Other instrument for ${name}`);
  other.append(new Option("Other…", ""), ...INSTRUMENTS.filter((i) => !QUICK.includes(i.name)).map((i) => new Option(i.name, i.name)));
  other.addEventListener("change", () => other.value && set(other.value));
  const row = document.createElement("div");
  row.className = "rv-q-row";
  row.append(...buttons, other);
  box.append(q, row);
  return box;
}

/** The split button shows for a part with two staves (homr's "Piano" for any two staves joined at the left). */
function showStavesSplit(): void {
  $("rv-staves-row").hidden = !doc || !hasTwoStaves(doc, staffChoice()[0]);
}
ui.staff.addEventListener("change", showStavesSplit);

function staffChoice(): [string, number] {
  const [part, staff] = ui.staff.value.split(":");
  return [part, Number(staff)];
}

ui.inst.replaceChildren(...INSTRUMENTS.map((i) => new Option(i.name, i.name)));
ui.clef.replaceChildren(...CLEFS.map((c) => new Option(c.name, c.id)));
ui.key.replaceChildren(...KEYS.map((k) => new Option(k.name, String(k.fifths))));
ui.key.value = "0";

$("rv-inst-go").addEventListener("click", () =>
  fix((d) => {
    const [part] = staffChoice();
    const old = staves(d).find((s) => s.part === part)?.name ?? part;
    setInstrument(d, part, ui.inst.value);
    return `${old} is now ${ui.inst.value}`;
  }),
);
$("rv-staves-go").addEventListener("click", () =>
  fix((d) => {
    const [part] = staffChoice();
    const old = staves(d).find((s) => s.part === part)?.name ?? part;
    splitPart(d, part);
    return `${old} split into two instruments, one per staff`;
  }),
);
$("rv-clef-go").addEventListener("click", () =>
  fix((d, from) => {
    const [part, staff] = staffChoice();
    const name = staves(d).find((s) => s.part === part && s.staff === staff)?.name ?? part;
    const to = setClef(d, part, staff, from, ui.clef.value as Clef, ui.move.checked);
    const clef = CLEFS.find((c) => c.id === ui.clef.value)!.name.toLowerCase();
    return `${name}: ${clef} clef in measures ${measureNumber(d, from)}–${measureNumber(d, to)}${ui.move.checked ? ", notes moved with it" : ""}`;
  }),
);
$("rv-key-go").addEventListener("click", () =>
  fix((d, from) => {
    const to = setKey(d, from, Number(ui.key.value));
    return `${ui.key.selectedOptions[0].text} in measures ${measureNumber(d, from)}–${measureNumber(d, to)}`;
  }),
);
$("rv-time-go").addEventListener("click", () =>
  fix((d, from) => {
    const beats = Math.max(1, Math.min(32, Math.round(Number(ui.beats.value) || 4)));
    const to = setTime(d, from, beats, Number(ui.beatType.value));
    return `${beats}/${ui.beatType.value} time in measures ${measureNumber(d, from)}–${measureNumber(d, to)}`;
  }),
);
function undo(): void {
  const last = history.pop();
  if (last == null || !doc) return;
  const had = noteCount(doc);
  doc = new DOMParser().parseFromString(last.xml, "application/xml");
  changes.pop();
  version++;
  stopPlay();
  fillStaffs();
  clearTimeout(relining);
  if (last.at && !last.at.bars && sheet && ui.panes.dataset.show === "both" && sheetHas === version - 1) {
    sheetHas = version;
    void sheet.renote(overScore(doc), last.at.page, last.at.changed, noteCount(doc) - had).then(() => editing && markUndrawn());
  } else void draw();
  if (editing) {
    choose(last.at ? { note: last.at.note, page: last.at.page } : chosen, true, false);
    status("Took back the last fix.");
  }
}
ui.undo.addEventListener("click", undo);

/** The PDF-only buttons (Send to Flat, Soundslice, Crop) for the score on screen. */
function showPdfTools(): void {
  const it = items[at];
  ui.flat.disabled = ui.soundslice.disabled = ui.crop.disabled = !it?.pdf;
  ui.crop.textContent = it?.pdf && cropOf(it.pdf) ? "Crop score area ✓" : "Crop score area";
  if (flatArmed && flatArmed !== it?.pdf?.name) {
    flatArmed = "";
    ui.flat.textContent = "Send to Flat";
  }
}

let flatArmed = ""; // the PDF a first press of Send to Flat was for: the second press sends it

/** Send to Flat: the PC uploads the PDF to Flat's paid reader and puts the MusicXML back in place of this one (the
 * old one is kept as .prev). Two presses, because it spends Flat credits. */
async function sendToFlat(): Promise<void> {
  const it = items[at];
  const lib = library();
  if (!it?.pdf || !lib) return;
  const pdf = it.pdf;
  if (flatArmed !== pdf.name) {
    flatArmed = pdf.name;
    const pages = pdf.pages ? `${pdf.pages} page${pdf.pages > 1 ? "s" : ""}, so about ${pdf.pages} Flat credit${pdf.pages > 1 ? "s" : ""}` : "one Flat credit a page";
    const out = flatOut(lastPc.get()?.status);
    if (out) {
      ui.flat.textContent = "Try Flat anyway";
      return status(
        `Flat is out of credits${out.since ? ` (ran out ${new Date(out.since).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })})` : ""}, so your PC is skipping it. ` +
          `Buy a page pack at flat.io first. Press again to try anyway (${pages}): if Flat still has no credits it fails at once with that reason, it won't wait in the queue.`,
        "error",
      );
    }
    ui.flat.textContent = "Sure? Send to Flat";
    return status(`Your PC will send this PDF to Flat (${pages}) and replace this MusicXML with Flat's reading; this one is kept as a backup. Press again to send.`);
  }
  flatArmed = "";
  ui.flat.textContent = "Send to Flat";
  ui.flat.disabled = true;
  try {
    await lib.requestConversion([{ piece: it.piece, file: pdf }], new Date(), true, "flat");
    const here = reconvertHere.all();
    here[pdf.name] = new Date().toISOString();
    reconvertHere.save(here);
    libraryChanged();
    status("Sent to your PC's queue for Flat. The new reading shows up in Review when it's back (needs your Flat token in Settings).");
  } catch (e) {
    status((e as Error).message, "error");
  } finally {
    ui.flat.disabled = false;
  }
}

export const SOUNDSLICE_URL = "https://www.soundslice.com/sheet-music-scanner/";

/** Soundslice has no way for an app to upload: open its scanner and put the PDF on this device to pick there. */
async function toSoundslice(): Promise<void> {
  const it = items[at];
  const lib = library();
  if (!it?.pdf || !lib) return;
  const pdf = it.pdf;
  window.open(SOUNDSLICE_URL, "_blank", "noopener"); // first, while the press still lets a new tab open
  status("Getting the PDF…");
  try {
    const data = await lib.downloadPdf(it.piece, pdf);
    const file = new File([data], pdf.name, { type: "application/pdf" });
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(file), download: file.name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    const back = pdf.name.replace(/\.pdf$/i, "-soundslice.musicxml");
    status(`Saved ${pdf.name} to this device. In Soundslice, upload it and scan it, then export MusicXML and save it in this piece's Drive folder as ${back}: your PC checks it and it shows up in Review.`);
  } catch (e) {
    status(`Couldn't get the PDF: ${(e as Error).message}`, "error");
  }
}

const canFix = (it: ReviewItem) => !/\.mxl$/i.test(it.xml.name); // the PC replaces the score with plain MusicXML

async function load(i: number): Promise<void> {
  at = i;
  const it = items[i];
  const mine = ++shown;
  stopPlay();
  ui.playFrom.value = "1";
  doc = null;
  history = [];
  changes = [];
  discardArmed = false;
  page = 0;
  ui.bars.hidden = true;
  ui.prev.disabled = i === 0;
  ui.next.disabled = i === items.length - 1;
  ui.name.textContent = it.piece.title;
  ui.sub.textContent = [it.piece.composer, it.xml.edition || it.xml.variant, `${i + 1} of ${items.length}`].filter(Boolean).join(" · ");
  ui.note.value = "";
  ui.found.textContent = it.xml.quality_note ? `The converter says: ${it.xml.quality_note}` : "";
  ui.found.hidden = !it.xml.quality_note;
  ui.found.removeAttribute("data-open");
  ui.fix.hidden = !canFix(it);
  showPdfTools();
  status("Loading…");
  osmd?.clear();
  closeOver();
  version++;
  fillStaffs();
  const lib = library();
  if (!lib) return status("Your library isn't connected.", "error");

  pdfFrame(null);
  pdfUrl = null;
  ui.pdfTab.disabled = ui.fullPdf.disabled = true;
  ui.pdfMsg.hidden = true;
  if (!it.pdf) {
    ui.pdfMsg.hidden = false;
    ui.pdfMsg.textContent = "There's no PDF beside this score.";
  } else
    lib
      .open(it.piece, it.pdf, false)
      .then(({ link }) => {
        if (mine !== shown) return;
        if (!link) throw new Error("no link");
        pdfUrl = link;
        ui.pdfTab.disabled = ui.fullPdf.disabled = false;
        pdfFrame(link.replace(/\/view(\?.*)?$/, "/preview"));
      })
      .catch(() => {
        if (mine !== shown) return;
        ui.pdfMsg.hidden = false;
        ui.pdfMsg.textContent = "Couldn't show the PDF (offline?).";
      });

  try {
    const { data } = await lib.open(it.piece, it.xml);
    if (mine !== shown) return;
    if (!data) throw new Error("the file couldn't be downloaded");
    doc = new DOMParser().parseFromString(scoreText(it.xml.name, data), "application/xml");
    if (doc.getElementsByTagName("parsererror").length) throw new Error("it isn't valid MusicXML");
    fillStaffs();
    const review = reviewedHere.all()[it.xml.name] ?? it.xml.review;
    status(review ? `You ${review} this before.` : "");
    await draw();
  } catch (e) {
    if (mine !== shown) return;
    ui.xmlMsg.hidden = false;
    ui.xmlMsg.textContent = ui.overNote.textContent = `Couldn't load the MusicXML: ${(e as Error).message}`;
    status("");
  }
}

// ---- Listening: the player and its sounds load the first time Play is pressed ----
type Playback = typeof import("./review-play");
let playback: Playback | null = null;
let playTimer: number | null = null;

function setPlaying(on: boolean): void {
  ui.play.textContent = on ? "■ Stop" : "▶ Play";
  ui.play.setAttribute("aria-pressed", String(on));
  ui.fullPlay.textContent = on ? "■" : "▶";
  ui.fullPlay.setAttribute("aria-pressed", String(on));
  ui.fullPlay.setAttribute("aria-label", on ? "Stop" : "Play");
  if (playTimer !== null) window.clearInterval(playTimer);
  playTimer = null;
  ui.playAt.textContent = "";
  if (on) followOver();
  else sheet?.hide();
  if (on)
    playTimer = window.setInterval(() => {
      const m = playback?.nowMeasure();
      ui.playAt.textContent = m ? `m. ${m}` : "";
    }, 250);
}

function stopPlay(): void {
  playback?.stop();
  setPlaying(false);
}

/** Plays the score as fixed so far, from the chosen measure, or stops it. A tapped note plays from that note. */
async function togglePlay(tapped?: { pageFirst: number; beat: number }): Promise<void> {
  if (playback?.isPlaying() && !tapped) return stopPlay();
  if (!doc) return;
  const mine = shown;
  const xml = serialize(doc);
  ui.play.disabled = true;
  try {
    playback ??= await import("./review-play");
    if (mine !== shown) return;
    const measures = await playback.play(xml, Number(ui.playFrom.value) || 1, Number(ui.speed.value) / 100, () => setPlaying(false), tapped);
    if (mine !== shown) return playback.stop();
    ui.playFrom.max = String(measures);
    setPlaying(true);
  } catch (e) {
    status((e as Error).message, "error");
  } finally {
    ui.play.disabled = false;
  }
}

/** Unsaved fixes are only thrown away on a second press. Returns whether it's fine to leave this score. */
function mayLeave(): boolean {
  if (!changes.length || discardArmed) return true;
  discardArmed = true;
  status(`You have ${changes.length} unsaved fix${changes.length > 1 ? "es" : ""}. Approve to save them, or press again to discard.`, "error");
  return false;
}

async function decide(verdict: "approved" | "rejected"): Promise<void> {
  const it = items[at];
  const lib = library();
  if (!lib || !doc) return;
  ui.approve.disabled = ui.reject.disabled = true;
  status(verdict === "approved" ? "Saving…" : "Saving the rejection…");
  try {
    const fixes = verdict === "approved" ? changes : [];
    if (fixes.length) await lib.writeFixedScore(it.piece.id, it.xml.name, serialize(doc));
    await saveVerdict(lib, it.piece, it.xml, verdict, { note: ui.note.value.trim(), fixes });
    onDone(it.xml.name, verdict);
    changes = [];
    history = [];
    const saved = verdict === "approved" ? (fixes.length ? `Approved with ${fixes.length} fix${fixes.length > 1 ? "es" : ""}; your PC puts them into the MusicXML.` : "Approved.") : `Rejected. ${REJECT_NOTE}`;
    if (at < items.length - 1) {
      await load(at + 1);
      status(`${saved} Here's the next one.`);
    } else {
      fillStaffs();
      status(`${saved} That was the last one.`);
    }
  } catch (e) {
    status((e as Error).message, "error");
  } finally {
    ui.approve.disabled = ui.reject.disabled = false;
  }
}

/** Hands the MusicXML (with any fixes) to the device: the share sheet on a phone, a download on a computer. */
async function edit(): Promise<void> {
  const it = items[at];
  if (!doc) return;
  const file = new File([serialize(doc)], it.xml.name.replace(/\.mxl$/i, ".musicxml"), { type: "application/vnd.recordare.musicxml+xml" });
  const mobile = /Android|iPhone|iPad/i.test(navigator.userAgent);
  try {
    if (mobile && navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: it.piece.title });
      status("Sent to the app you picked.");
      return;
    }
  } catch (e) {
    if ((e as Error).name === "AbortError") return;
  }
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(file), download: file.name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  status(`Downloaded ${file.name}: open it from your downloads. To keep your edits, save it as MusicXML over pieces/${it.piece.id}/${it.xml.name} in the library folder.`);
}

ui.prev.addEventListener("click", () => mayLeave() && void load(at - 1));
ui.next.addEventListener("click", () => mayLeave() && void load(at + 1));
ui.close.addEventListener("click", () => mayLeave() && ui.dialog.close());
ui.dialog.addEventListener("cancel", (e) => {
  if (ui.dialog.dataset.full !== undefined) {
    e.preventDefault(); // the phone's Back button leaves full screen first
    return setFull(false);
  }
  if (editing) {
    e.preventDefault();
    return doneEditing();
  }
  if (!mayLeave()) e.preventDefault();
});
ui.dialog.addEventListener("close", () => {
  stopPlay();
  setFull(false);
  pdfFrame(null);
  closeOver();
  osmd?.clear();
  doc = null;
  shown++;
});
ui.barsPrev.addEventListener("click", () => {
  page = Math.max(0, page - 1);
  void draw();
});
ui.barsNext.addEventListener("click", () => {
  page++;
  void draw();
});
for (const b of ui.dialog.querySelectorAll<HTMLButtonElement>(".rv-show button")) b.addEventListener("click", () => show(b.dataset.show ?? "both", true));
ui.pdfTab.addEventListener("click", openPdfTab);
ui.fullPdf.addEventListener("click", openPdfTab);
ui.full.addEventListener("click", () => setFull(ui.dialog.dataset.full === undefined));
ui.fullExit.addEventListener("click", () => setFull(false));
ui.fullPlay.addEventListener("click", () => void togglePlay());
ui.zoomIn.addEventListener("click", () => zoom(1.2));
ui.zoomOut.addEventListener("click", () => zoom(1 / 1.2));
for (const b of [ui.edNotes, ui.fullEdit]) b.addEventListener("click", () => (editing ? doneEditing() : setEditing(true)));
$("rv-ed-done").addEventListener("click", doneEditing);
ui.found.addEventListener("click", () => ui.found.toggleAttribute("data-open"));
ui.more.addEventListener("click", () => {
  const open = !ui.bottom.hasAttribute("data-more");
  ui.bottom.toggleAttribute("data-more", open);
  ui.more.setAttribute("aria-expanded", String(open));
  ui.more.textContent = open ? "Less ▾" : "More ▴";
});
ui.approve.addEventListener("click", () => void decide("approved"));
ui.reject.addEventListener("click", () => void decide("rejected"));
ui.edit.addEventListener("click", () => void edit());
ui.drive.addEventListener("click", () => void openDrive());
ui.crop.addEventListener("click", () => {
  const it = items[at];
  if (!it?.pdf) return;
  openCrop(it.piece, it.pdf, (said) => {
    showPdfTools();
    status(`${said} To convert it again ${said.startsWith("Crop saved") ? "with only that part" : "in full"}, tick it in the Review list and press Reconvert.`);
  }).catch((e: Error) => status(`Couldn't open the crop window: ${e.message}`, "error"));
});
ui.flat.addEventListener("click", () => void sendToFlat());
ui.soundslice.addEventListener("click", () => void toSoundslice());
ui.play.addEventListener("click", () => void togglePlay());
ui.tempo.addEventListener("change", changeTempo);
ui.playFrom.addEventListener("change", showTempo);

// Tap a note in the drawn MusicXML to listen from there (tapping again while it plays jumps)
ui.xml.addEventListener("click", (e) => {
  if (!osmd || !doc || drawing === 0) return;
  tapPlaces ??= beatPlaces(osmd, ui.xml);
  const c = ui.xml.getBoundingClientRect();
  const beat = beatAt(tapPlaces, e.clientX - c.left + ui.xml.scrollLeft, e.clientY - c.top + ui.xml.scrollTop);
  if (beat === null) return;
  void togglePlay({ pageFirst, beat });
});

// Tap a bar on the PDF (Both) to listen from there; while editing, tap a note to choose or add it
ui.over.addEventListener("click", (e) => {
  if (editing) {
    void tapped(e);
    return;
  }
  const beat = sheet?.beatUnder(e.clientX, e.clientY) ?? null;
  if (beat !== null) void togglePlay({ pageFirst: 0, beat });
});

/** Opens this piece's folder in Google Drive, where its PDF and MusicXML can be changed. */
async function openDrive(): Promise<void> {
  const it = items[at];
  const lib = library();
  if (!it || !lib) return status("Your library isn't connected.", "error");
  if (await openPieceFolder(lib, it.piece.id)) status(`Opened the folder for ${it.piece.title} in Google Drive.`);
  else status("Couldn't find this piece's folder in Drive (offline?).", "error");
}

/** Opens the window on items[start]; Previous and Next go through the rest. */
export function openReview(list: ReviewItem[], start: number, done: (name: string, status: string) => void): void {
  items = list;
  onDone = done;
  ui.dialog.showModal();
  awakeWhileOpen(ui.dialog);
  const saved = store.get<string>("reviewShow");
  show(saved === "pdf" || saved === "both" || saved === "xml" ? saved : phone() && window.innerWidth < window.innerHeight ? "xml" : "both");
  void load(start);
}
