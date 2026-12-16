/**
 * The Review window: a converted score's PDF and MusicXML side by side (or one at a time on a phone), with quick
 * fixes for the clef, key, time signature and instrument, a Play button to listen to it (see review-play.ts), then
 * Approve or Reject.
 *
 * Loaded only when a review is opened, with the score renderer, so it costs nothing at startup. The PDF is shown
 * by Google Drive's own viewer, so it isn't downloaded or drawn here.
 */
import type { OpenSheetMusicDisplay } from "opensheetmusicdisplay";
import { $, store } from "../core/app";
import { library, libraryChanged, reconvertHere, reviewedHere } from "../core/library/connection";
import { openPieceFolder } from "../core/library/library";
import { flatOut, type LibraryFile, type Piece } from "../core/library/model";
import { lastPc } from "../core/pc";
import { guardRenderer, skippedNote, takeSkipped } from "../core/osmd-safety";
import { timed } from "../core/perf";
import { beatAt, beatPlaces, type BeatPlace } from "../core/tap";
import { DEFAULT_TEMPO, scoreText } from "../core/score";
import { isFlagged, setSplit } from "./split-list";
import { cropOf, openCrop } from "../import/crop";
import { REJECT_NOTE, saveVerdict } from "./verdict";
import { changeSplit, currentSplit, onSplitChanged } from "./split-store";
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
  split: $<HTMLButtonElement>("rv-split"),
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
  more: $<HTMLButtonElement>("rv-more"),
  bottom: document.querySelector<HTMLElement>("#rv .rv-bottom")!,
};

let items: ReviewItem[] = [];
let at = 0;
let doc: Document | null = null; // the MusicXML being reviewed, with any fixes made so far
let history: string[] = []; // the score before each fix, for Undo
let changes: string[] = [];
let discardArmed = false; // a second press of Close/Next/Previous throws unsaved fixes away
let onDone: (name: string, status: string) => void = () => {};
let osmd: OpenSheetMusicDisplay | null = null;
let shown = 0; // which score is on screen, so a slow load of an earlier one can't replace it
let page = 0; // which group of bars is drawn
let pageFirst = 0; // index of the first bar drawn
let tapPlaces: BeatPlace[] | null = null; // where the drawn notes are, found on the first tap after a draw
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
}

function show(mode: string, remember = false): void {
  ui.panes.dataset.show = mode;
  if (remember) store.set("reviewShow", mode);
  for (const b of ui.dialog.querySelectorAll<HTMLButtonElement>(".rv-show button")) b.setAttribute("aria-pressed", String(b.dataset.show === mode));
  if (mode !== "pdf") void draw();
}

async function renderer(): Promise<OpenSheetMusicDisplay> {
  if (osmd) return osmd;
  const m = await import("opensheetmusicdisplay");
  guardRenderer(m as unknown as Record<string, unknown>);
  osmd = new m.OpenSheetMusicDisplay(ui.xml, { autoResize: false, backend: "svg", drawTitle: true, drawPartNames: true, drawingParameters: "compacttight", disableCursor: true });
  return osmd;
}

const baseZoom = () => (phone() ? 0.55 : ui.panes.dataset.show === "both" ? 0.65 : 0.85);

/** Lays the drawn bars out again, at a new size or for a new width, without loading them again. */
function relayout(): void {
  if (!osmd || !doc || drawing === 0 || ui.panes.dataset.show === "pdf") return;
  try {
    osmd.zoom = baseZoom() * zoomBy;
    osmd.render();
    tapPlaces = null;
  } catch {
    void draw();
  }
}

function zoom(by: number): void {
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

/** Draws the MusicXML (as fixed so far) into its pane: the whole score, or one page of bars of a long one. */
async function draw(): Promise<void> {
  if (!doc || ui.panes.dataset.show === "pdf") return;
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
function fix(what: (d: Document, from: number) => string): void {
  if (!doc) return;
  const from = Math.max(1, Math.min(measureCount(doc), Math.round(Number(ui.from.value) || 1)));
  const saved = serialize(doc);
  try {
    changes.push(what(doc, from));
    history.push(saved);
    discardArmed = false;
    stopPlay();
    fillStaffs();
    status("");
    void draw();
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
ui.undo.addEventListener("click", () => {
  const last = history.pop();
  if (last == null) return;
  doc = new DOMParser().parseFromString(last, "application/xml");
  changes.pop();
  stopPlay();
  fillStaffs();
  void draw();
});

/** Shows whether the score on screen is flagged for splitting (only a PDF can be split). */
function showSplit(): void {
  const it = items[at];
  const on = !!it?.pdf && isFlagged(currentSplit(), it.piece.id, it.pdf.name);
  ui.split.disabled = !it?.pdf;
  ui.flat.disabled = ui.soundslice.disabled = ui.crop.disabled = !it?.pdf;
  ui.crop.textContent = it?.pdf && cropOf(it.pdf) ? "Crop score area ✓" : "Crop score area";
  if (flatArmed && flatArmed !== it?.pdf?.name) {
    flatArmed = "";
    ui.flat.textContent = "Send to Flat";
  }
  ui.split.setAttribute("aria-pressed", String(on));
  ui.split.textContent = on ? "To split ✓" : "Flag for splitting";
}

function toggleSplit(): void {
  const it = items[at];
  if (!it?.pdf) return;
  const pdf = it.pdf;
  const on = isFlagged(currentSplit(), it.piece.id, pdf.name);
  changeSplit((l) => setSplit(l, it.piece.id, pdf.name, it.piece.title, on ? "off" : "flagged"));
  status(on ? "Taken off the To split list." : "Added to the To split list (its button is in the Review tab). Split it from there, or on your PC.");
}
onSplitChanged(() => {
  if (ui.dialog.open) showSplit();
});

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
  showSplit();
  status("Loading…");
  osmd?.clear();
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
    ui.xmlMsg.textContent = `Couldn't load the MusicXML: ${(e as Error).message}`;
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
  if (!mayLeave()) e.preventDefault();
});
ui.dialog.addEventListener("close", () => {
  stopPlay();
  setFull(false);
  pdfFrame(null);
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
    showSplit();
    status(`${said} To convert it again ${said.startsWith("Crop saved") ? "with only that part" : "in full"}, tick it in the Review list and press Reconvert.`);
  }).catch((e: Error) => status(`Couldn't open the crop window: ${e.message}`, "error"));
});
ui.split.addEventListener("click", toggleSplit);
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
  const saved = store.get<string>("reviewShow");
  show(saved === "pdf" || saved === "both" || saved === "xml" ? saved : phone() && window.innerWidth < window.innerHeight ? "xml" : "both");
  void load(start);
}
