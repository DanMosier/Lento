/**
 * The Edit MusicXML window (Library › piece › Edit › Edit MusicXML, or Import › To split): the score drawn large, and
 * rows under it, one per change. Each row names a bar, and can give a new tempo (BPM) from that bar, or start a new
 * piece there ("Split into new MusicXML", with the new piece's name). Rows' bars are highlighted on the score, and a
 * tap on a bar puts it in the row being edited.
 *
 * Saving with tempo changes only writes the score back (as <score>.fixed, which the PC puts in place, like Review's
 * quick fixes). With splits, each piece is saved as its own MusicXML in inbox/<name> (split MusicXML)/, filed by the
 * PC like the PDF splitter's pieces; they can be made into one work, and the original moved to Originals (pre-split).
 * The cutting itself is xml.ts. Its own module, loaded only when the window opens; the score renderer loads then too.
 */
import type { OpenSheetMusicDisplay } from "opensheetmusicdisplay";
import { store } from "../core/app";
import { timed } from "../core/perf";
import { guardRenderer } from "../core/osmd-safety";
import { setTempo, tempoAt } from "../core/tempo-marks";
import { fileName, sanitize } from "./plan";
import { barName, barRange, cutAdvice, makePiece, parseXml, printedNumbers, rangesFor, readBars, suggestXmlCuts, xmlStem, type Bar } from "./xml";

export interface XmlEditSource {
  name: string; // the MusicXML's file name
  title: string; // the piece's title, which names the new pieces ("Title - 2")
  composer?: string;
  load: () => Promise<string>;
  /** Saves the whole score with its tempo changes (no splits). */
  saveScore: (xml: string) => Promise<void>;
  /** Saves the new pieces in inbox/<folder>/; left out where there is no library (download only). */
  saveSplit?: (folder: string, files: { name: string; bytes: Uint8Array }[], progress: (done: number) => void) => Promise<{ names: string[]; link?: string }>;
  /** Makes the saved pieces (paths in the library) one work, and says where it is. */
  collect?: (name: string, paths: string[], asWork: boolean) => string;
  /** Asks the PC to move the original (this MusicXML, and the PDF it was made from) to Originals (pre-split). */
  moveOriginal?: () => Promise<void>;
  /** Called after the pieces are saved (marks the book done on the To split list). */
  saved?: () => void;
}

interface Row {
  bar: string;
  bpm: string;
  split: boolean;
  name: string;
  named: boolean; // typed in, so it stays when the pieces are numbered again
  why?: string; // why its split was suggested
}

const MOVE_KEY = "xmlsplit.moveOriginal"; // the ticks, kept on this device (on unless unticked)
const WORK_KEY = "xmlsplit.work";

let ui: ReturnType<typeof build> | null = null;
let src: XmlEditSource | null = null;
let doc: Document | null = null;
let bars: Bar[] = [];
let printed = true;
let byName = new Map<string, number>();
let rows: Row[] = [];
let active = -1; // the row a tap on the score fills in
let firstName = "";
let firstNamed = false;
let busy = false;
let opened = 0;
let osmd: OpenSheetMusicDisplay | null = null;
let boxes: { x: number; y: number; w: number; h: number }[] = []; // each bar on the drawn score, in px

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
}

function build() {
  const close = el("button", { type: "button", textContent: "✕", ariaLabel: "Close" });
  const name = el("strong");
  const sub = el("small");
  const sheet = el("div", { className: "sx-sheet" });
  const marks = el("div", { className: "sx-marks" });
  const score = el("div", { className: "sx-score", id: "sx-score" }, sheet, marks);
  const scoreMsg = el("p", { className: "hint sx-score-msg" });
  const pane = el("div", { className: "sx-pane" }, scoreMsg, score);
  const how = el("p", { className: "hint sx-how" });
  const list = el("ol", { className: "sx-rows", id: "sx-rows" });
  const add = el("button", { type: "button", id: "sx-add", textContent: "+ Add a bar" });
  const suggest = el("button", { type: "button", id: "sx-suggest", textContent: "Suggest splits", title: "Look for final bar lines and bar numbers starting again, where new pieces usually start" });
  const firstBox = el("input", { type: "text", id: "sx-first", maxLength: 110, autocomplete: "off", ariaLabel: "Name of the first piece" });
  const first = el("label", { className: "sx-first", htmlFor: "sx-first", hidden: true }, el("span", { id: "sx-first-range" }), firstBox);
  const rowsBox = el("section", { className: "sx-rows-box", ariaLabel: "Changes" }, how, list, first, el("div", { className: "sx-row-tools" }, add, suggest));
  const workBox = el("input", { type: "checkbox", id: "sx-work" });
  const work = el("label", { className: "sp-move", htmlFor: "sx-work", hidden: true }, workBox, "Make all pieces into a work");
  const moveBox = el("input", { type: "checkbox", id: "sx-move" });
  const move = el(
    "label",
    { className: "sp-move", htmlFor: "sx-move", hidden: true, title: "Your PC moves this MusicXML and the PDF it was made from to the Originals (pre-split) folder in Lento App Data, which Lento doesn't read. Nothing is deleted." },
    moveBox,
    "Then move the original out of the library",
  );
  const download = el("button", { type: "button", id: "sx-download", textContent: "Download" });
  const save = el("button", { type: "button", id: "sx-save", className: "primary", textContent: "Save" });
  const statusLine = el("p", { id: "sx-status", className: "status", role: "status" });
  statusLine.setAttribute("aria-live", "polite");
  const d = el(
    "dialog",
    { id: "sx", className: "sx rv", ariaLabel: "Edit MusicXML" },
    el("header", { className: "rv-top" }, el("div", { className: "rv-title" }, name, sub), close),
    pane,
    rowsBox,
    el("footer", { className: "rv-bottom sp-bottom" }, work, move, download, save, statusLine),
  );
  document.body.append(d);
  close.addEventListener("click", () => leave());
  d.addEventListener("cancel", (e) => {
    e.preventDefault();
    leave();
  });
  d.addEventListener("close", () => {
    opened++;
    osmd?.clear();
    sheet.replaceChildren();
    marks.replaceChildren();
    boxes = [];
    doc = null;
  });
  add.addEventListener("click", () => {
    rows.push({ bar: "", bpm: "", split: false, name: "", named: false });
    active = rows.length - 1;
    redraw(`.sx-row:nth-child(${rows.length}) .sx-bar`);
  });
  suggest.addEventListener("click", () => suggestRows());
  firstBox.addEventListener("input", () => {
    firstName = firstBox.value.trim();
    firstNamed = !!firstName;
    showFiles();
  });
  score.addEventListener("click", (e) => tapScore(e));
  workBox.addEventListener("change", () => store.set(WORK_KEY, workBox.checked));
  moveBox.addEventListener("change", () => store.set(MOVE_KEY, moveBox.checked));
  download.addEventListener("click", () => void run(downloadAll));
  save.addEventListener("click", () => void run(saveAll));
  return { dialog: d, name, sub, pane, score, sheet, marks, scoreMsg, how, list, first, firstBox, add, suggest, work, workBox, move, moveBox, download, save, status: statusLine };
}

function status(text: string, kind: "info" | "error" | "ok" = "info"): void {
  if (!ui) return;
  ui.status.textContent = text;
  ui.status.dataset.kind = kind;
}

function leave(): void {
  if (busy) return status("Still saving. Wait a moment.");
  ui?.dialog.close();
}

export async function openXmlEditor(source: XmlEditSource): Promise<void> {
  ui ??= build();
  if (ui.dialog.open) ui.dialog.close();
  const mine = ++opened;
  src = source;
  rows = [{ bar: "", bpm: "", split: false, name: "", named: false }];
  active = 0;
  firstName = "";
  firstNamed = false;
  bars = [];
  ui.name.textContent = `Edit MusicXML: ${source.title}`;
  ui.sub.textContent = source.name;
  ui.workBox.checked = store.get<boolean>(WORK_KEY) !== false;
  ui.moveBox.checked = store.get<boolean>(MOVE_KEY) !== false;
  ui.scoreMsg.textContent = "Loading the score…";
  ui.scoreMsg.hidden = false;
  ui.list.replaceChildren();
  status("");
  ui.dialog.showModal();
  try {
    const text = await timed("xml-edit-open", async () => {
      const t = await source.load();
      if (mine !== opened) return null;
      doc = parseXml(t);
      bars = readBars(doc);
      printed = printedNumbers(bars);
      byName = new Map(bars.map((b) => [barName(bars, b.index, printed), b.index]));
      return t;
    });
    if (!text || mine !== opened) return;
    ui.how.textContent = `${bars.length} bars, ${printed ? "numbered as printed" : "counted from the start of the file (this score numbers its bars again in places)"}. Type a bar or tap it on the score, then a new tempo, or tick Split to start a new piece there.`;
    redraw();
    void drawScore(text, mine);
  } catch (e) {
    if (mine === opened) {
      ui.scoreMsg.textContent = "";
      status(`Couldn't open it: ${(e as Error).message}`, "error");
    }
  }
}

// ---- the score ----

async function drawScore(xml: string, mine: number): Promise<void> {
  if (!ui) return;
  ui.scoreMsg.textContent = bars.length > 300 ? `Drawing ${bars.length} bars… You can type your changes below meanwhile.` : "Drawing the score…";
  try {
    const m = await import("opensheetmusicdisplay");
    if (mine !== opened) return;
    guardRenderer(m as unknown as Record<string, unknown>);
    osmd ??= new m.OpenSheetMusicDisplay(ui.sheet, { autoResize: false, backend: "svg", drawTitle: true, drawPartNames: true, drawingParameters: "compacttight", disableCursor: true, drawMeasureNumbers: true });
    await timed("xml-edit-draw", async () => {
      await osmd!.load(xml);
      if (mine !== opened) return;
      osmd!.zoom = window.matchMedia("(max-width: 760px)").matches ? 0.55 : 0.8;
      osmd!.render();
    });
    if (mine !== opened) return;
    ui.scoreMsg.hidden = true;
    measureBoxes();
    showMarks();
  } catch (e) {
    if (mine === opened) ui.scoreMsg.textContent = `Couldn't draw the score (${(e as Error).message}). You can still type bars below.`;
  }
}

/** Where each bar sits on the drawn score (every staff of it), in px from the score box's top left. */
function measureBoxes(): void {
  boxes = [];
  if (!osmd?.GraphicSheet || !ui) return;
  const svg = ui.sheet.querySelector("svg");
  if (!svg) return;
  const unit = 10 * osmd.zoom;
  const c = ui.score.getBoundingClientRect();
  const s = svg.getBoundingClientRect();
  const ox = s.left - c.left;
  const oy = s.top - c.top;
  osmd.GraphicSheet.MeasureList.forEach((row, i) => {
    const staves = row.filter((gm) => gm?.PositionAndShape);
    if (!staves.length) return;
    const ps = staves.map((gm) => gm.PositionAndShape);
    const x = Math.min(...ps.map((p) => p.AbsolutePosition.x));
    const y = Math.min(...ps.map((p) => p.AbsolutePosition.y));
    const right = Math.max(...ps.map((p) => p.AbsolutePosition.x + p.Size.width));
    const bottom = Math.max(...ps.map((p) => p.AbsolutePosition.y)) + 4;
    boxes[i] = { x: ox + x * unit, y: oy + (y - 1.5) * unit, w: (right - x) * unit, h: (bottom - y + 3) * unit };
  });
}

/** The bars named in the rows, highlighted on the score: a new piece, a new tempo, or both. */
function showMarks(): void {
  if (!ui) return;
  const out: HTMLElement[] = [];
  rows.forEach((r, k) => {
    const i = indexOf(r.bar);
    const b = i === null ? undefined : boxes[i];
    if (!b) return;
    const end = b.x + 130 > ui!.score.clientWidth; // near the right edge: its label goes leftwards
    const m = el("div", { className: `sx-mark${r.split ? " split" : ""}${k === active ? " active" : ""}${end ? " end" : ""}` });
    Object.assign(m.style, { left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` });
    const label = [r.split ? "✂ new piece" : "", bpmOf(r) ? `♩ = ${bpmOf(r)}` : ""].filter(Boolean).join(" · ") || `bar ${r.bar}`;
    m.append(el("span", { textContent: label }));
    out.push(m);
  });
  ui.marks.replaceChildren(...out);
}

/** A tap on a bar puts it in the row being edited (a new row when that one already has a bar). */
function tapScore(e: MouseEvent): void {
  if (!ui || busy || !boxes.length) return;
  const c = ui.score.getBoundingClientRect();
  const x = e.clientX - c.left;
  const y = e.clientY - c.top;
  const i = boxes.findIndex((b) => b && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
  if (i < 0) return;
  const name = barName(bars, i, printed);
  if (!(active >= 0 && rows[active] && !rows[active].bar)) {
    const empty = rows.findIndex((r) => !r.bar);
    if (empty >= 0) active = empty;
    else {
      rows.push({ bar: "", bpm: "", split: false, name: "", named: false });
      active = rows.length - 1;
    }
  }
  rows[active].bar = name;
  redraw(`.sx-row:nth-child(${active + 1}) .sx-bpm`);
  status(`Bar ${name} in row ${active + 1}. Type a new tempo, or tick Split.`);
}

function scrollToBar(i: number | null): void {
  const b = i === null ? undefined : boxes[i];
  if (!b || !ui) return;
  const pane = ui.pane;
  const top = b.y + ui.score.offsetTop;
  if (top < pane.scrollTop || top + b.h > pane.scrollTop + pane.clientHeight) pane.scrollTo({ top: Math.max(0, top - 20), behavior: "smooth" });
}

// ---- the rows ----

const indexOf = (bar: string): number | null => {
  const t = bar.trim().replace(/^(bar|m\.?)\s*/i, "");
  return t ? (byName.get(t) ?? null) : null;
};
const bpmOf = (r: Row): number | null => {
  const n = Number(r.bpm);
  return r.bpm.trim() && n >= 10 && n <= 500 ? Math.round(n) : null;
};

/** The bars that start new pieces, in order. */
function cuts(): number[] {
  const set = new Set<number>();
  for (const r of rows) {
    const i = r.split ? indexOf(r.bar) : null;
    if (i !== null && i > 0) set.add(i);
  }
  return [...set].sort((a, b) => a - b);
}

/** Suggested names, numbered by place ("Title - 2"), wherever no name was typed. */
function number(): void {
  const title = src?.title || "Piece";
  const c = cuts();
  if (!firstNamed) firstName = `${title} - 1`;
  for (const r of rows) {
    if (!r.split || r.named) continue;
    const i = indexOf(r.bar);
    const k = i === null ? -1 : c.indexOf(i);
    r.name = `${title} - ${k >= 0 ? k + 2 : "#"}`;
  }
}

function suggestRows(): void {
  const found = suggestXmlCuts(bars);
  const have = new Set(rows.map((r) => indexOf(r.bar)));
  let n = 0;
  for (const f of found) {
    if (have.has(f.at)) {
      const r = rows.find((x) => indexOf(x.bar) === f.at);
      if (r && !r.split) (r.split = true), n++;
      continue;
    }
    const empty = rows.findIndex((r) => !r.bar.trim() && !r.bpm.trim());
    const row = { bar: barName(bars, f.at, printed), bpm: "", split: true, name: "", named: false, why: f.why };
    if (empty >= 0) rows[empty] = row;
    else rows.push(row);
    n++;
  }
  rows.sort((a, b) => (indexOf(a.bar) ?? 1e9) - (indexOf(b.bar) ?? 1e9));
  redraw();
  status(n ? `Suggested ${n} split${n === 1 ? "" : "s"}: check each one on the score, then save.` : "No clear piece starts found (no final bar lines or bar numbers starting again). Type the bars yourself.");
}

/** Draws the rows again; `focus` (a selector) gets the keyboard back after. */
function redraw(focus?: string): void {
  if (!ui) return;
  checks = [];
  number();
  ui.list.replaceChildren(...rows.map(rowEl));
  refreshRows();
  if (focus) ui.list.querySelector<HTMLElement>(focus)?.focus();
}

let checks: (() => void)[] = []; // each row's notes and suggested name, brought up to date

/** Everything the rows show that depends on the other rows, without drawing them again. */
function refreshRows(): void {
  if (!ui) return;
  number();
  checks.forEach((c) => c());
  const c = cuts();
  ui.first.hidden = !c.length;
  if (c.length) {
    ui.first.querySelector("#sx-first-range")!.textContent = `First piece (${barRange(bars, 0, c[0])})`;
    if (document.activeElement !== ui.firstBox) ui.firstBox.value = firstName;
  }
  ui.work.hidden = !c.length || !src?.collect;
  ui.move.hidden = !c.length || !src?.moveOriginal || !src.saveSplit;
  ui.save.hidden = !src?.saveSplit && !!c.length;
  ui.download.hidden = !c.length;
  showFiles();
  showMarks();
}

function rowEl(r: Row, k: number): HTMLLIElement {
  const bar = el("input", { type: "text", className: "sx-bar", inputMode: "numeric", value: r.bar, placeholder: "Bar", autocomplete: "off", ariaLabel: `Bar of change ${k + 1}` });
  const bpm = el("input", { type: "number", className: "sx-bpm", min: "10", max: "500", value: r.bpm, autocomplete: "off", ariaLabel: `New tempo from that bar (BPM), change ${k + 1}` });
  const split = el("input", { type: "checkbox", className: "sx-split", checked: r.split });
  const splitLab = el("label", { className: "sx-split-lab" }, split, "Split into new MusicXML");
  const name = el("input", { type: "text", className: "sx-name", value: r.name, maxLength: 110, autocomplete: "off", hidden: !r.split, ariaLabel: `Name of the new piece, change ${k + 1}` });
  const del = el("button", { type: "button", className: "sx-del", textContent: "✕", ariaLabel: `Remove change ${k + 1}`, title: "Remove this row" });
  const note = el("small", { className: "sx-note" });
  const li = el("li", { className: `sx-row${k === active ? " active" : ""}` }, el("div", { className: "sx-line" }, el("label", { className: "sx-f" }, el("span", { textContent: "Bar" }), bar), el("label", { className: "sx-f" }, el("span", { textContent: "New BPM" }), bpm), splitLab, del), name, note);
  const check = () => {
    const i = indexOf(r.bar);
    const tempoNow = i !== null && doc ? tempoAt(doc, i + 1) : null;
    bpm.placeholder = tempoNow ? String(tempoNow) : "—";
    const says: string[] = [];
    if (r.bar.trim() && i === null) says.push(`There's no bar ${r.bar.trim()} in this score (bars ${barName(bars, 0, printed)}–${barName(bars, bars.length - 1, printed)}).`);
    if (r.bpm.trim() && !bpmOf(r)) says.push("Choose a tempo between 10 and 500 BPM.");
    if (r.split && i === 0) says.push("The first bar already starts the first piece.");
    if (r.split && i !== null && i > 0) {
      const advice = cutAdvice(bars, i);
      says.push(`New piece: ${barRange(bars, i, cuts().find((c) => c > i) ?? bars.length)}.${advice ? ` Careful: ${advice}.` : ""}`);
    }
    if (r.why && r.split) says.push(`Suggested: ${r.why}.`);
    note.textContent = says.join(" ");
    note.dataset.kind = says.some((s) => /no bar|between 10|already|Careful/.test(s)) ? "warn" : "";
  };
  check();
  checks[k] = () => {
    if (r.split && !r.named && document.activeElement !== name) name.value = r.name;
    check();
  };
  const focusRow = () => {
    if (active === k) return;
    active = k;
    ui?.list.querySelectorAll(".sx-row").forEach((x, j) => x.classList.toggle("active", j === k));
    showMarks();
  };
  li.addEventListener("focusin", focusRow);
  bar.addEventListener("input", () => {
    r.bar = bar.value;
    refreshRows();
  });
  bar.addEventListener("change", () => {
    scrollToBar(indexOf(r.bar));
    refreshRows(); // not a full redraw, which would take the keyboard away
  });
  bpm.addEventListener("input", () => {
    r.bpm = bpm.value;
    check();
    showMarks();
    showFiles();
  });
  split.addEventListener("change", () => {
    r.split = split.checked;
    redraw(r.split ? `.sx-row:nth-child(${k + 1}) .sx-name` : undefined);
  });
  name.addEventListener("input", () => {
    r.name = name.value.trim();
    r.named = !!r.name;
    showFiles();
  });
  del.addEventListener("click", () => {
    rows.splice(k, 1);
    if (!rows.length) rows.push({ bar: "", bpm: "", split: false, name: "", named: false });
    active = Math.min(active, rows.length - 1);
    redraw();
  });
  return li;
}

/** The pieces to make: each one's bars and name. */
function pieces(): { from: number; to: number; title: string }[] {
  const c = cuts();
  const names = new Map<number, string>();
  for (const r of rows) {
    const i = r.split ? indexOf(r.bar) : null;
    if (i !== null && i > 0 && !names.has(i)) names.set(i, r.name || `${src?.title} - ${c.indexOf(i) + 2}`);
  }
  return rangesFor(c, bars.length).map((g, k) => ({ ...g, title: k === 0 ? firstName || `${src?.title} - 1` : names.get(g.from)! }));
}

/** "01 - Composer - Title.musicxml", as the PDF splitter names its pieces, never two the same. */
function namesFor(list: { title: string }[]): string[] {
  const used = new Set<string>();
  return list.map((p, i) => {
    const base = fileName(i + 1, p.title, src?.composer).replace(/\.pdf$/, ".musicxml");
    let n = base;
    for (let k = 2; used.has(n.toLowerCase()); k++) n = base.replace(/\.musicxml$/, ` (${k}).musicxml`);
    used.add(n.toLowerCase());
    return n;
  });
}

function showFiles(): void {
  if (!ui) return;
  const c = cuts();
  const tempos = rows.filter((r) => bpmOf(r) !== null && indexOf(r.bar) !== null).length;
  const ok = !!doc && !busy && (c.length > 0 || tempos > 0);
  ui.save.disabled = ui.download.disabled = !ok;
  ui.save.textContent = c.length ? `Save ${c.length + 1} pieces` : tempos ? `Save ${tempos} tempo change${tempos === 1 ? "" : "s"}` : "Save";
  ui.download.textContent = c.length ? `Download ${c.length + 1} MusicXML` : "Download";
}

// ---- saving ----

/** The score with the tempo rows put in, as a new document (the one opened stays as it was). */
function withTempos(): Document {
  const d = doc!.cloneNode(true) as Document;
  for (const r of rows) {
    const i = indexOf(r.bar);
    const bpm = bpmOf(r);
    if (i !== null && bpm !== null) setTempo(d, i + 1, bpm);
  }
  return d;
}

const pause = () => new Promise((r) => setTimeout(r, 0));

/** The new pieces, made one after another (the page stays responsive between them). */
async function makeAll(): Promise<{ name: string; bytes: Uint8Array; warnings: string[] }[]> {
  const d = withTempos();
  const list = pieces();
  const names = namesFor(list);
  const out: { name: string; bytes: Uint8Array; warnings: string[] }[] = [];
  for (const [k, p] of list.entries()) {
    status(`Making ${k + 1} of ${list.length}…`);
    await pause();
    const made = makePiece(d, p, src?.composer);
    out.push({ name: names[k], bytes: new TextEncoder().encode(made.xml), warnings: made.warnings.map((w) => `${p.title}: ${w}`) });
  }
  return out;
}

async function run(fn: () => Promise<void>): Promise<void> {
  if (!doc || busy || !ui) return;
  busy = true;
  showFiles();
  ui.dialog.classList.add("busy");
  try {
    await fn();
  } catch (e) {
    status(`Didn't finish: ${(e as Error).message}`, "error");
  } finally {
    busy = false;
    ui.dialog.classList.remove("busy");
    showFiles();
  }
}

async function saveAll(): Promise<void> {
  const s = src!;
  if (!cuts().length) {
    status("Saving to Google Drive…");
    await s.saveScore(`<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(withTempos())}`);
    return status("Tempo saved. Your PC puts the changed score in place within a minute or so; Practice uses it after that.", "ok");
  }
  if (!s.saveSplit) return;
  const files = await makeAll();
  const folder = `${sanitize(xmlStem(s.name))} (split MusicXML)`;
  status(`Saving 1 of ${files.length} to Google Drive…`);
  const { names, link } = await s.saveSplit(folder, files, (n) => status(`Saving ${Math.min(n + 1, files.length)} of ${files.length} to Google Drive…`));
  s.saved?.();
  const warn = files.flatMap((f) => f.warnings);
  ui!.status.replaceChildren(
    `Saved ${names.length} MusicXML to inbox/${folder} in your library. Your PC adds them to Library › To file within a minute or so, and makes a PDF for each.${warn.length ? ` Note: ${warn.join("; ")}.` : ""} `,
    ...(link ? [el("a", { href: link, target: "_blank", rel: "noopener", textContent: "Open the folder" })] : []),
  );
  ui!.status.dataset.kind = "ok";
  if (s.collect && ui!.workBox.checked) ui!.status.append(` ${s.collect(s.title, names.map((n) => `inbox/${folder}/${n}`), true)}`);
  if (s.moveOriginal && ui!.moveBox.checked) {
    try {
      await s.moveOriginal();
      ui!.status.append(" Your PC moves the original to Originals (pre-split), out of the library.");
    } catch (e) {
      ui!.status.append(` The original stays in the library: couldn't ask your PC to move it (${(e as Error).message}).`);
    }
  }
}

async function downloadAll(): Promise<void> {
  const files = await makeAll();
  const { zipSync } = await import("fflate");
  const zip = zipSync(Object.fromEntries(files.map((f) => [f.name, [f.bytes, { level: 6 }]])));
  const name = `${sanitize(xmlStem(src!.name))} (split).zip`;
  const a = el("a", { href: URL.createObjectURL(new Blob([zip as Uint8Array<ArrayBuffer>], { type: "application/zip" })), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  status(`Downloaded ${name} with ${files.length} MusicXML files.`, "ok");
}
