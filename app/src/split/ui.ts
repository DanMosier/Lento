/**
 * The PDF splitter window: every page of the PDF as a small picture. Tap a page to open it large, then split at its
 * top or between two lines of music; "Suggest splits" reads the pages and marks where it thinks
 * each piece starts (detect.ts), for you to check. Name the pieces, then save them to the library in Drive (or
 * download them). It works on a phone as well as the PC: everything runs in the browser, nothing goes to the PC.
 * Opened from the To split list in Convert PDF, or with a PDF from this device.
 *
 * Its own module, loaded only when a splitter opens; pdf.js loads only then too (see pdf.ts), and the page reading
 * for suggestions only when asked for (scan.ts, in a worker).
 */
import { store } from "../core/app";
import { timed } from "../core/perf";
import { snapCut, type PageLayout } from "./detect";
import {
  addCut,
  bookmarkCuts,
  fileNames,
  mergeSuggestions,
  moveCut,
  normalizeCuts,
  pageRange,
  partsForCuts,
  removeCut,
  splitFolder,
  stemOf,
  toggleTop,
  type Cut,
  type Part,
} from "./plan";
import type { PdfDoc } from "./pdf";
import type { PageReader } from "./scan";
import type { CropNote } from "./crop-note";

export interface SplitSource {
  pdfName: string; // the PDF's file name, which names the folder the pieces go in
  title: string; // what the whole PDF is (the library's title, or the file name)
  composer?: string;
  load: () => Promise<ArrayBuffer>;
  /** Saves the pieces to the library; left out for a PDF from this device (download only). */
  save?: (folder: string, files: { name: string; bytes: Uint8Array }[], progress: (done: number) => void) => Promise<{ names: string[]; link?: string }>;
  /** Where pieces start, found by the PC's library scan: used when the PDF has no bookmarks (check them, then save). */
  cuts?: Cut[];
  /** Called after a save, so the PDF can be marked done on the To split list. */
  saved?: () => void;
  /**
   * Makes a collection (a Library setlist) of the saved pieces, by their paths in the library, or with asWork the
   * movements of one work (one Library row that opens to them), and says where it is. Left out where there is no
   * library; the splitter only asks, the host keeps them.
   */
  collect?: (name: string, paths: string[], asWork: boolean) => string;
  /**
   * Asks the PC to move the whole PDF (with its MusicXML) to "Originals (pre-split)" in the library folder, which
   * Lento doesn't read, once its pieces are saved. Left out for a PDF from this device. Nothing is deleted.
   */
  moveOriginal?: () => Promise<void>;
  /**
   * Crop mode ("Crop score area"): the same pages and cuts, but instead of saving pieces it saves which sections the
   * converter reads, as a note beside the PDF (crop-note.ts). `note` is the one saved before, if any.
   */
  crop?: { note: unknown; save: (note: CropNote) => Promise<void> };
}

const MOVE_KEY = "split.moveOriginal"; // the "Move the original" tick, kept on this device (on unless unticked)
const OPEN_KEY = "split.piecesOpen"; // the list of pieces open or folded down, kept on this device (open to begin with)

const THUMB = 240; // CSS pixels the pages are drawn at; the grid shows them smaller or at this size

let dlg: HTMLDialogElement | null = null;
let ui: ReturnType<typeof build>;
let src: SplitSource | null = null;
let doc: PdfDoc | null = null;
let pages = 0;
let cuts: Cut[] = [{ page: 1, y: 0 }];
let parts: Part[] = [];
let reader: PageReader | null = null; // measures pages, for suggestions and for snapping cuts made by hand
let scanning = false;
let stopScan = false;
let viewing = 0; // the page open in the page view (0: the grid is showing)
let busy = false;
let saved = false; // saved to the library, and nothing changed since: a second press would only make copies
let offered: string[] | null = null; // the saved pieces' paths, while the collection question is showing
let opened = 0; // which PDF is showing, so a slow load of an earlier one is thrown away
let observer: IntersectionObserver | null = null;
const near = new Set<number>(); // pages in or close to view, not drawn yet
let drawing = false;
let cropping = false; // crop mode: sections to read or skip, saved as a note (see SplitSource.crop)
let W = "Piece"; // what a part is called: a piece, or in crop mode a section

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
}

function build() {
  const close = el("button", { type: "button", id: "sp-close", textContent: "✕", ariaLabel: "Close" });
  const name = el("strong", { id: "sp-name" });
  const sub = el("small", { id: "sp-sub" });
  const size = el("button", { type: "button", id: "sp-size", textContent: "Bigger pages", title: "Show the pages larger, to read titles" });
  size.setAttribute("aria-pressed", "false");
  const suggest = el("button", { type: "button", id: "sp-suggest", textContent: "Suggest splits", title: "Read the pages and mark where each piece seems to start" });
  const hint = el("p", {
    className: "hint sp-hint",
    textContent: "Tap a page to open it, then split at its top or between two lines of music.",
  });
  const tools = el("div", { className: "sp-tools" }, suggest, hint);
  const grid = el("div", { id: "sp-grid", className: "sp-grid" });
  grid.setAttribute("role", "list");
  grid.setAttribute("aria-label", "Pages");

  // the page view: one page large, to place, move and remove cuts inside it
  const prev = el("button", { type: "button", id: "sp-prev", textContent: "‹", ariaLabel: "Previous page" });
  const next = el("button", { type: "button", id: "sp-next", textContent: "›", ariaLabel: "Next page" });
  const where = el("span", { id: "sp-view-page", className: "sp-view-page" });
  const done = el("button", { type: "button", id: "sp-view-done", className: "primary", textContent: "Done" });
  const viewHint = el("p", {
    className: "hint sp-view-hint",
    textContent: "Tap between two lines of music to start a piece there. Drag ⠿ to move a cut, ✕ to remove it.",
  });
  const sheetCanvas = el("canvas", { width: 300, height: 388 });
  const lines = el("div", { className: "sp-lines" });
  const sheet = el("div", { id: "sp-sheet", className: "sp-sheet" }, sheetCanvas, lines);
  const viewBody = el("div", { className: "sp-view-body" }, sheet);
  watchWidth(viewBody);
  const top = el("button", { type: "button", id: "sp-top", textContent: "Split at top of this page" });
  top.setAttribute("aria-pressed", "false");
  const view = el(
    "section",
    { id: "sp-view", className: "sp-view", hidden: true, ariaLabel: "Page" },
    el("div", { className: "sp-view-bar" }, prev, where, next, done),
    viewHint,
    viewBody,
    el("div", { className: "sp-view-foot" }, top),
  );

  const list = el("ol", { id: "sp-parts", className: "sp-parts" });
  // the list folds down to its title bar, to give the pages the room; kept folded or open on this device
  const summaryText = el("span", { textContent: "Pieces" });
  const fold = el("span", { className: "sp-fold" });
  const summary = el("summary", { id: "sp-parts-title" }, summaryText, fold);
  const partsBox = el("details", { className: "sp-parts-box", open: store.get<boolean>(OPEN_KEY) !== false }, summary, list);
  const showFold = () => {
    fold.textContent = partsBox.open ? "Hide ▾" : "Show ▴";
    summary.title = partsBox.open ? "Fold the list down, to see more of the pages" : "Show the list of pieces";
  };
  showFold();
  partsBox.addEventListener("toggle", () => {
    store.set(OPEN_KEY, partsBox.open);
    showFold();
  });
  const download = el("button", { type: "button", id: "sp-download", textContent: "Download" });
  const save = el("button", { type: "button", id: "sp-save", className: "primary", textContent: "Save to library" });
  const moveBox = el("input", { type: "checkbox", id: "sp-move" });
  const move = el(
    "label",
    { className: "sp-move", htmlFor: "sp-move", title: "The PC moves it to the Originals (pre-split) folder in Lento App Data, which Lento doesn't read. Nothing is deleted." },
    moveBox,
    "Then move the original PDF out of the library",
  );
  moveBox.addEventListener("change", () => store.set(MOVE_KEY, moveBox.checked));
  const statusLine = el("p", { id: "sp-status", className: "status", role: "status" });
  statusLine.setAttribute("aria-live", "polite");
  // after a save: offer to keep the new pieces together as a collection
  const collectName = el("input", { type: "text", id: "sp-collect-name", maxLength: 80, autocomplete: "off" });
  collectName.setAttribute("aria-label", "Name of the work or collection");
  const collectAsk = el("label", { htmlFor: "sp-collect-name", id: "sp-collect-ask" });
  const collectWork = el("button", { type: "submit", className: "primary", textContent: "Movements of one work", title: "One row in the Library that opens to these pieces, in this order", value: "work" });
  const collectMake = el("button", { type: "submit", textContent: "Collection (setlist)", title: "A setlist in Library › Setlists; the pieces stay rows of their own", value: "set" });
  const collectSkip = el("button", { type: "button", textContent: "No thanks" });
  const collect = el(
    "form",
    { id: "sp-collect", className: "sp-collect", hidden: true },
    collectAsk,
    el("div", { className: "sp-collect-row" }, collectName, collectWork, collectMake, collectSkip),
  );
  const d = el(
    "dialog",
    { id: "sp", className: "sp rv", ariaLabel: "Split a PDF" },
    el("header", { className: "rv-top" }, el("div", { className: "rv-title" }, name, sub), size, close),
    tools,
    grid,
    view,
    partsBox,
    el("footer", { className: "rv-bottom sp-bottom" }, collect, move, download, save, statusLine),
  );
  document.body.append(d);
  close.addEventListener("click", () => leave());
  d.addEventListener("cancel", (e) => {
    e.preventDefault(); // Escape: leave the page view first, and never close halfway through an upload
    if (viewing) closeView();
    else leave();
  });
  d.addEventListener("close", reset);
  d.addEventListener("keydown", (e) => {
    if (!viewing || (e.target as Element).closest("input")) return;
    if (e.key === "ArrowLeft") showPage(viewing - 1);
    if (e.key === "ArrowRight") showPage(viewing + 1);
  });
  size.addEventListener("click", () => {
    size.setAttribute("aria-pressed", String(grid.classList.toggle("big")));
  });
  suggest.addEventListener("click", () => void suggestSplits());
  grid.addEventListener("click", (e) => {
    const t = e.target as Element;
    const cell = t.closest<HTMLElement>(".sp-page");
    if (!cell || busy) return;
    openView(Number(cell.dataset.page)); // the page large: split at its top, or between two lines of music
  });

  prev.addEventListener("click", () => showPage(viewing - 1));
  next.addEventListener("click", () => showPage(viewing + 1));
  done.addEventListener("click", () => closeView());
  top.addEventListener("click", () => {
    if (busy || viewing <= 1) return;
    const page = viewing;
    change(toggleTop(cuts, page, pages));
    const i = parts.findIndex((p) => p.start === page && p.startY === 0);
    status(i > 0 ? `${W} ${i + 1} starts at the top of page ${page}.` : `Cut at the top of page ${page} removed: ${countText()}.`);
  });
  sheet.addEventListener("click", (e) => {
    if (busy || (e.target as Element).closest("button")) return;
    const r = sheet.getBoundingClientRect();
    const y = snap((e.clientY - r.top) / r.height);
    const page = viewing;
    if (page === 1 && y === 0) return;
    change(addCut(cuts, page, y, pages));
    const i = parts.findIndex((p) => p.start === page && Math.abs(p.startY - y) < 0.03);
    if (i > 0) status(`${W} ${i + 1} starts ${y === 0 ? "at the top of" : "partway down"} page ${page}.`);
  });
  lines.addEventListener("pointerdown", (e) => {
    const handle = (e.target as Element).closest<HTMLElement>(".sp-handle");
    if (!handle || busy) return;
    e.preventDefault();
    dragCut(handle, e);
  });
  lines.addEventListener("click", (e) => {
    const del = (e.target as Element).closest<HTMLElement>(".sp-del");
    if (!del || busy) return;
    const k = Number(del.closest<HTMLElement>(".sp-line")!.dataset.cut);
    change(removeCut(cuts, k, pages));
    status(`Cut removed: that ${W.toLowerCase()} joins the one before.`);
  });
  lines.addEventListener("keydown", (e) => {
    const handle = (e.target as Element).closest<HTMLElement>(".sp-handle");
    if (!handle || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const k = Number(handle.closest<HTMLElement>(".sp-line")!.dataset.cut);
    const y = cuts[k].y + (e.key === "ArrowUp" ? -0.01 : 0.01);
    if (y > 0.02 && y < 0.98) change(moveCut(cuts, k, y, pages), `.sp-line[data-cut="${k}"] .sp-handle`);
  });
  download.addEventListener("click", () => void downloadParts());
  save.addEventListener("click", () => void (cropping ? saveCrop(false) : saveParts()));
  collect.addEventListener("submit", (e) => {
    e.preventDefault();
    makeCollection((e as SubmitEvent).submitter?.getAttribute("value") === "work");
  });
  collectSkip.addEventListener("click", () => {
    collect.hidden = true;
    offered = null;
  });
  const clear = el("button", { type: "button", id: "sp-clear", textContent: "Clear crop", hidden: true, title: "Read the whole PDF again" });
  save.before(clear);
  clear.addEventListener("click", () => void saveCrop(true));
  return { clear, hint, viewHint, move, moveBox, collect, collectName, collectAsk, dialog: d, name, sub, grid, list, summary: summaryText, partsBox, download, save, status: statusLine, size, suggest, tools, view, where, prev, next, sheet, sheetCanvas, lines, top };
}

const countText = () => {
  const kept = parts.filter((p) => p.keep).length;
  const w = W.toLowerCase();
  return `${parts.length} ${w}${parts.length === 1 ? "" : "s"}${kept < parts.length ? ` (${kept} kept)` : ""}`;
};

/** After any change to the cuts: redraws, and keeps the keyboard where it was (`focus`, a selector in the page view). */
function change(next: Cut[], focus?: string): void {
  cuts = next;
  saved = false;
  hideCollect();
  refresh();
  if (focus) ui.lines.querySelector<HTMLElement>(focus)?.focus();
}

function status(text: string, kind: "info" | "error" | "ok" = "info"): void {
  ui.status.textContent = text;
  ui.status.dataset.kind = kind;
}

function leave(): void {
  if (busy) return status("Still saving. It closes by itself when done, or wait a moment.");
  ui.dialog.close();
}

function reset(): void {
  opened++;
  stopScan = true;
  observer?.disconnect();
  observer = null;
  near.clear();
  reader?.destroy();
  reader = null;
  void doc?.loadingTask.destroy();
  doc = null;
  viewing = 0;
  ui.view.hidden = true;
  ui.grid.hidden = false;
  ui.tools.hidden = false;
  ui.grid.replaceChildren();
  ui.list.replaceChildren();
}

const titleFor = (n: number, cut: Cut) => cut.title || `${src?.title ?? "Piece"} - Piece ${n}`;

export async function openSplitter(source: SplitSource): Promise<void> {
  dlg ??= (ui = build()).dialog;
  if (ui.dialog.open) ui.dialog.close();
  src = source;
  cropping = !!source.crop;
  W = cropping ? "Section" : "Piece";
  ui.dialog.classList.toggle("crop", cropping);
  ui.dialog.ariaLabel = cropping ? "Crop score area" : "Split a PDF";
  ui.suggest.hidden = cropping;
  ui.clear.hidden = !cropping || !source.crop?.note;
  ui.hint.textContent = cropping
    ? "Tap a page to open it and cut between lines of music, then untick the sections the converter should skip."
    : "Tap a page to open it, then split at its top or between two lines of music.";
  ui.viewHint.textContent = cropping
    ? "Tap between two lines of music to cut there. Drag ⠿ to move a cut, ✕ to remove it."
    : "Tap between two lines of music to start a piece there. Drag ⠿ to move a cut, ✕ to remove it.";
  const mine = ++opened;
  pages = 0;
  cuts = [{ page: 1, y: 0 }];
  parts = [];
  saved = false;
  hideCollect();
  scanning = false;
  ui.name.textContent = cropping ? `Crop: ${source.title}` : source.title;
  ui.sub.textContent = source.pdfName;
  ui.save.hidden = !source.save && !cropping;
  ui.download.hidden = cropping;
  ui.move.hidden = !source.save || !source.moveOriginal || cropping;
  ui.moveBox.checked = store.get<boolean>(MOVE_KEY) !== false;
  ui.download.classList.toggle("primary", !source.save);
  ui.save.disabled = ui.download.disabled = ui.suggest.disabled = true;
  ui.suggest.textContent = "Suggest splits";
  ui.grid.replaceChildren();
  ui.list.replaceChildren();
  status("Loading the PDF…");
  ui.dialog.showModal();
  try {
    await timed("split-open", async () => {
      const [{ openPdf, bookmarks }, data, note] = await Promise.all([import("./pdf"), source.load(), cropping ? import("./crop-note") : null]);
      if (mine !== opened) return;
      const d = await openPdf(new Uint8Array(data));
      if (mine !== opened) return void d.loadingTask.destroy();
      doc = d;
      pages = d.numPages;
      if (note) {
        // crop mode: the saved sections back in place, or the whole PDF as one section to cut
        const spans = note.spansOf(source.crop?.note);
        cuts = spans ? note.cutsFor(spans, pages) : [{ page: 1, y: 0 }];
        parts = partsForCuts(cuts, pages, [], titleFor).map((p) => ({ ...p, keep: !spans || note.keptBy(spans, p) }));
        saved = !!spans;
        fillGrid();
        refresh();
        return status(
          spans
            ? `${pages} pages. Saved crop: your PC reads ${note.describeCrop(spans, pages)}. Change the cuts or ticks and save again, or Clear crop.`
            : `${pages} pages. Open a page and cut where the music you want starts and ends, then untick the sections to skip and press Save crop.`,
        );
      }
      const marks = bookmarkCuts(await bookmarks(d), pages);
      const found = !marks && source.cuts?.length ? source.cuts.filter((c) => c.page <= pages) : null;
      cuts = normalizeCuts(marks ?? found ?? [], pages);
      parts = partsForCuts(cuts, pages, [], titleFor);
      ui.suggest.disabled = false;
      fillGrid();
      refresh();
      status(
        marks
          ? `${pages} pages. The PDF's bookmarks suggest ${parts.length} pieces: check where each starts, then save.`
          : found
            ? `${pages} pages. Your PC's scan suggests ${parts.length} pieces: check where each starts (tap a page to open it), then save.`
            : `${pages} pages. Tap the first page of each piece after the first and press Split at top, or press Suggest splits.`,
      );
    });
  } catch (e) {
    if (mine === opened) status((e as Error).message || "Couldn't open this PDF.", "error");
  }
}

function fillGrid(): void {
  observer = new IntersectionObserver(
    (seen) => {
      for (const s of seen) {
        const n = Number((s.target as HTMLElement).dataset.page);
        if (s.isIntersecting) near.add(n);
        else near.delete(n); // scrolled past before its turn: skip it for now
      }
      void drawNext();
    },
    { root: ui.grid, rootMargin: "300px 0px" },
  );
  const cells: HTMLElement[] = [];
  for (let n = 1; n <= pages; n++) {
    const canvas = el("canvas", { width: 85, height: 110 });
    const pick = el(
      "button",
      { type: "button", className: "sp-pick" },
      el("span", { className: "sp-thumb" }, canvas, el("span", { className: "sp-marks" })),
      el("span", { className: "sp-num", textContent: String(n) }),
    );
    pick.title = "Open this page to split it";
    const cell = el("div", { className: "sp-page" }, pick);
    cell.dataset.page = String(n);
    cell.setAttribute("role", "listitem");
    cells.push(cell);
  }
  ui.grid.replaceChildren(...cells);
  for (const c of cells) observer.observe(c);
}

/** Draws the pages near the visible part of the grid, one at a time and in page order, so the page stays responsive. */
async function drawNext(): Promise<void> {
  if (drawing) return;
  drawing = true;
  const mine = opened;
  try {
    while (near.size && doc && mine === opened) {
      const n = Math.min(...near);
      near.delete(n);
      const cell = ui.grid.querySelector<HTMLElement>(`.sp-page[data-page="${n}"]`);
      if (!cell) continue;
      observer?.unobserve(cell);
      try {
        await drawPage(doc, n, cell.querySelector("canvas")!, THUMB);
      } catch {
        cell.classList.add("sp-broken");
      }
    }
  } finally {
    drawing = false;
  }
}

async function drawPage(d: PdfDoc, n: number, canvas: HTMLCanvasElement, width: number): Promise<void> {
  const { drawPage: draw } = await import("./pdf");
  await draw(d, n, canvas, width);
}

/** Redraws the markers on the pages, the page view and the list of pieces after a change. */
function refresh(): void {
  cuts = normalizeCuts(cuts, pages);
  parts = partsForCuts(cuts, pages, parts, titleFor);
  const partOf = (page: number) => {
    let k = 0;
    while (k + 1 < parts.length && parts[k + 1].start < page) k++;
    return k; // the piece the top of this page belongs to
  };
  for (const cell of ui.grid.querySelectorAll<HTMLElement>(".sp-page")) {
    const page = Number(cell.dataset.page);
    const i = partOf(page);
    const atTop = parts.findIndex((p) => p.start === page && p.startY === 0);
    const inside = cuts.map((c, k) => ({ c, k })).filter(({ c }) => c.page === page && c.y > 0);
    cell.classList.toggle("start", atTop >= 0);
    cell.classList.toggle("odd", (atTop >= 0 ? atTop : i) % 2 === 1);
    cell.classList.toggle("off", !parts[atTop >= 0 ? atTop : i]?.keep);
    const marks = cell.querySelector(".sp-marks")!;
    marks.replaceChildren(
      ...(atTop >= 0 ? [el("span", { className: `sp-mark${cuts[atTop].why && !cuts[atTop].manual ? " sug" : ""}`, textContent: `${W} ${atTop + 1}` })] : []),
      ...inside.map(({ c, k }) => {
        const m = el("span", { className: `sp-cutmark${c.why && !c.manual ? " sug" : ""}` }, el("span", { className: "sp-mark", textContent: `${W} ${k + 1}` }));
        m.style.top = `${c.y * 100}%`;
        return m;
      }),
    );
    const pick = cell.querySelector(".sp-pick")!;
    const label = [`Page ${page}`, ...(atTop >= 0 ? [`piece ${atTop + 1} starts here`] : []), ...inside.map(({ k }) => `piece ${k + 1} starts partway down`), "open to split"];
    pick.setAttribute("aria-label", label.join(", "));
  }
  if (viewing) drawLines();
  ui.list.replaceChildren(
    ...parts.map((p, i) => {
      const keep = el("input", { type: "checkbox", checked: p.keep, ariaLabel: cropping ? `Read section ${i + 1}` : `Keep piece ${i + 1}` });
      const title = cropping
        ? el("span", { className: "sp-sec", textContent: `${W} ${i + 1}` })
        : el("input", { type: "text", value: p.title, ariaLabel: `Title of piece ${i + 1}` });
      const go = el("button", { type: "button", className: "sp-range", textContent: pageRange(p), title: "Open its first page" });
      const join = el("button", { type: "button", className: "sp-join", textContent: "✕", ariaLabel: `Remove the split before piece ${i + 1}`, title: "Join with the piece before" });
      const file = el("small", { className: "sp-file" });
      keep.addEventListener("change", () => {
        p.keep = keep.checked;
        saved = false;
        refresh();
      });
      title.addEventListener("input", () => {
        if (!(title instanceof HTMLInputElement)) return;
        p.title = title.value.trim();
        p.named = !!p.title; // emptied: back to the suggested name
        saved = false;
        ui.save.disabled = busy;
        showNames(); // not a full redraw, which would take the keyboard away
      });
      go.addEventListener("click", () => openView(p.start));
      join.addEventListener("click", () => {
        if (busy) return;
        change(removeCut(cuts, i, pages));
        status(`Joined ${W.toLowerCase()} ${i + 1} onto ${W.toLowerCase()} ${i}.`);
      });
      const row = el("div", { className: "sp-row" }, keep, title, go, ...(i ? [join] : []));
      const why = p.why ? [el("small", { className: "sp-why", textContent: `Suggested: ${p.why}` })] : [];
      return el("li", { className: p.keep ? "" : "off" }, row, file, ...why);
    }),
  );
  showNames();
  const kept = parts.filter((p) => p.keep).length;
  ui.summary.textContent = `${W}s (${parts.length})`;
  const ready = !!doc && kept > 0 && !busy;
  ui.download.disabled = !ready;
  ui.save.disabled = !ready || saved;
  ui.clear.disabled = busy;
  ui.save.textContent = cropping
    ? saved ? "Crop saved ✓" : "Save crop"
    : saved ? "Saved ✓" : kept === 1 ? "Save 1 PDF to library" : `Save ${kept} PDFs to library`;
  ui.download.textContent = kept > 1 ? `Download ${kept} PDFs` : "Download";
}

/** Under each piece, the file it will be saved as. */
function showNames(): void {
  if (cropping) {
    ui.list.querySelectorAll(".sp-file").forEach((f, i) => (f.textContent = parts[i]?.keep ? "Converted" : "Skipped"));
    return;
  }
  const names = fileNames(parts, src?.composer);
  let k = 0;
  ui.list.querySelectorAll(".sp-file").forEach((f, i) => (f.textContent = parts[i]?.keep ? names[k++] : "Left out"));
}

// ---- the page view ----

function openView(page: number): void {
  if (!doc) return;
  ui.grid.hidden = true;
  ui.tools.hidden = true;
  ui.view.hidden = false;
  showPage(page);
}

function closeView(): void {
  const page = viewing;
  viewing = 0;
  ui.view.hidden = true;
  ui.grid.hidden = false;
  ui.tools.hidden = false;
  ui.grid.querySelector(`.sp-page[data-page="${page}"]`)?.scrollIntoView({ block: "nearest" });
}

/** The widest the page view gets on a big screen: past this a page is taller than any screen anyway. */
const SHEET_MAX = 1200;

/** Fits the open page to the width of the screen (minus the side gutters), so the music is as large as it can be. */
function fitSheet(): number {
  const body = ui.sheet.parentElement!;
  const css = getComputedStyle(body);
  const room = body.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
  const width = Math.max(200, Math.min(SHEET_MAX, Math.floor(room)));
  ui.sheet.style.width = `${width}px`;
  return width;
}

/** Turning the phone or resizing the window: fit the open page to the new width, and draw it sharp at that size. */
let fitWidth = 0;
let fitTimer = 0;
function watchWidth(body: HTMLElement): void {
  if (typeof ResizeObserver === "undefined") return;
  new ResizeObserver(() => {
    if (!viewing) return;
    const w = fitSheet();
    if (Math.abs(w - fitWidth) < 4) return;
    clearTimeout(fitTimer);
    fitTimer = window.setTimeout(() => viewing && showPage(viewing), 200);
  }).observe(body);
}

let viewDraw = 0;
function showPage(page: number): void {
  if (!doc || page < 1 || page > pages) return;
  viewing = page;
  ui.where.textContent = `Page ${page} of ${pages}`;
  ui.prev.disabled = page === 1;
  ui.next.disabled = page === pages;
  drawLines();
  const mine = ++viewDraw;
  const d = doc;
  void (async () => {
    const p = await d.getPage(page);
    const [x0, y0, x1, y1] = p.view;
    const turned = p.rotate % 180 !== 0;
    const ratio = turned ? (y1 - y0) / (x1 - x0) : (x1 - x0) / (y1 - y0);
    ui.sheet.style.aspectRatio = String(ratio);
    fitSheet();
    if (mine !== viewDraw) return;
    const canvas = el("canvas");
    fitWidth = ui.sheet.clientWidth;
    await drawPage(d, page, canvas, Math.max(300, fitWidth));
    if (mine === viewDraw && viewing === page) {
      ui.sheetCanvas.replaceWith(canvas);
      ui.sheetCanvas = canvas;
    }
  })().catch(() => {});
  // measure the page in the background, to snap cuts to the gaps between its lines of music
  void layoutOf(page).then(() => mine === viewDraw && viewing === page && drawLines());
}

async function layoutOf(page: number): Promise<PageLayout | undefined> {
  if (!doc) return undefined;
  if (!reader) {
    const { PageReader } = await import("./scan");
    if (!doc) return undefined;
    reader ??= new PageReader(doc);
  }
  return reader.layout(page).catch(() => undefined);
}

/** Where a tap or a drop on the page view puts the cut: the gap between lines of music nearest to it. */
function snap(y: number): number {
  const layout = reader?.known(viewing);
  if (!layout) return y <= 0.03 ? 0 : y;
  return snapCut(layout, y);
}

/** The cut lines over the open page, and faint guides where cuts fit between lines of music. */
function drawLines(): void {
  const page = viewing;
  const layout = reader?.known(page);
  const guides = (layout?.gaps.slice(1) ?? [])
    .filter((g) => !cuts.some((c) => c.page === page && Math.abs(c.y - g.cut) < 0.03))
    .map((g) => {
      const line = el("div", { className: "sp-guide" });
      line.style.top = `${g.cut * 100}%`;
      return line;
    });
  const lines = cuts
    .map((c, k) => ({ c, k }))
    .filter(({ c }) => c.page === page)
    .map(({ c, k }) => {
      const fixed = k === 0; // the top of page 1: always the start of piece 1
      const line = el(
        "div",
        { className: `sp-line${c.y === 0 ? " at-top" : ""}${c.why && !c.manual ? " sug" : ""}` },
        fixed
          ? el("span", { className: "sp-handle fixed", textContent: `${W} ${k + 1}` })
          : el("button", {
              type: "button",
              className: "sp-handle",
              textContent: `⠿ ${W} ${k + 1}`,
              ariaLabel: `Move the start of piece ${k + 1} (arrow keys)`,
              title: c.why && !c.manual ? `Suggested: ${c.why}` : "Drag to move",
            }),
        ...(fixed ? [] : [el("button", { type: "button", className: "sp-del", textContent: "✕", ariaLabel: `Remove this cut (piece ${k + 1} joins the one before)` })]),
      );
      line.dataset.cut = String(k);
      line.style.top = `${c.y * 100}%`;
      return line;
    });
  ui.lines.replaceChildren(...guides, ...lines);
  const atTop = cuts.some((c) => c.page === page && c.y === 0);
  ui.top.setAttribute("aria-pressed", String(atTop));
  ui.top.disabled = page === 1;
  const verb = cropping ? "Cut" : "Split";
  ui.top.textContent = page === 1 ? `${W} 1 starts at the top of page 1` : atTop ? `✓ ${verb} at top of this page` : `${verb} at top of this page`;
}

/** Dragging a cut's ⠿ up or down its page. */
function dragCut(handle: HTMLElement, down: PointerEvent): void {
  const line = handle.closest<HTMLElement>(".sp-line")!;
  const k = Number(line.dataset.cut);
  const r = ui.sheet.getBoundingClientRect();
  let y = cuts[k].y;
  let moved = false;
  handle.setPointerCapture(down.pointerId);
  line.classList.add("dragging");
  const move = (e: PointerEvent) => {
    y = Math.min(0.98, Math.max(0, (e.clientY - r.top) / r.height));
    moved ||= Math.abs(e.clientY - down.clientY) > 4;
    line.style.top = `${y * 100}%`;
  };
  const up = () => {
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", up);
    handle.removeEventListener("pointercancel", up);
    line.classList.remove("dragging");
    if (!moved) return void drawLines();
    // settle into a gap between lines of music when dropped close to one
    const layout = reader?.known(viewing);
    let to = y <= 0.03 ? 0 : y;
    for (const g of layout?.gaps.slice(1) ?? []) if (Math.abs(g.cut - y) < 0.025) to = g.cut;
    change(moveCut(cuts, k, to, pages));
    status(to === 0 ? "Moved to the top of the page." : "Cut moved.");
  };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", up);
  handle.addEventListener("pointercancel", up);
}

// ---- suggestions ----

async function suggestSplits(): Promise<void> {
  if (scanning) {
    stopScan = true;
    return;
  }
  if (!doc || busy) return;
  const mine = opened;
  scanning = true;
  stopScan = false;
  ui.suggest.textContent = "Stop";
  ui.suggest.setAttribute("aria-pressed", "true");
  try {
    await timed("split-suggest", async () => {
      const [{ PageReader }, { suggestCuts }] = await Promise.all([import("./scan"), import("./detect")]);
      if (mine !== opened || !doc) return;
      reader ??= new PageReader(doc);
      const layouts = await reader.all(
        (n) => mine === opened && status(`Looking for where pieces start: page ${n} of ${pages}…`),
        () => stopScan || mine !== opened,
      );
      if (mine !== opened) return;
      const found = suggestCuts(layouts);
      const before = cuts.length;
      cuts = mergeSuggestions(cuts, found, pages);
      saved = false;
      refresh();
      const inside = found.filter((f) => f.y > 0).length;
      const partly = layouts.length < pages ? ` Stopped after page ${layouts.length}.` : "";
      status(
        found.length
          ? `Suggested ${found.length} split${found.length === 1 ? "" : "s"}${inside ? ` (${inside} inside a page)` : ""}: ${countText()}. Check each one (tap a page to open it), then save.${partly}`
          : `No clear piece starts found${cuts.length > 1 || before > 1 ? " besides the ones marked" : ""}. Tap the pages where pieces start to split them.${partly}`,
      );
    });
  } catch (e) {
    if (mine === opened) status(`Couldn't read the pages for suggestions (${(e as Error).message}).`, "error");
  } finally {
    if (mine === opened) {
      scanning = false;
      ui.suggest.textContent = "Suggest splits";
      ui.suggest.removeAttribute("aria-pressed");
    }
  }
}

/** The new PDFs, one per kept piece, made one after another. */
async function makeParts(): Promise<{ name: string; bytes: Uint8Array }[]> {
  const { extractPart } = await import("./pdf");
  const kept = parts.filter((p) => p.keep);
  const names = fileNames(parts, src?.composer);
  const out: { name: string; bytes: Uint8Array }[] = [];
  for (const [i, p] of kept.entries()) {
    status(`Making ${i + 1} of ${kept.length}…`);
    out.push({ name: names[i], bytes: await extractPart(doc!, p) });
  }
  return out;
}

async function run(fn: () => Promise<void>): Promise<void> {
  if (!doc || busy) return;
  busy = true;
  refresh();
  ui.dialog.classList.add("busy");
  try {
    await fn();
  } catch (e) {
    status(`Didn't finish: ${(e as Error).message}`, "error");
  } finally {
    busy = false;
    ui.dialog.classList.remove("busy");
    if (ui.dialog.open) refresh();
  }
}

/** Crop mode: saves which sections to read (or, with `clear` or everything ticked, that the whole PDF is read). */
function saveCrop(clear: boolean): Promise<void> {
  return run(async () => {
    const s = src!;
    const { noteFor, clearedNote, describeCrop } = await import("./crop-note");
    const note = clear ? null : noteFor(parts, pages);
    status("Saving to Google Drive…");
    await s.crop!.save(note ?? clearedNote());
    s.crop!.note = note;
    saved = !!note;
    ui.clear.hidden = !note;
    status(
      note
        ? `Crop saved. Your PC reads only ${describeCrop(note.keep!, pages)} when it converts this PDF; the PDF itself isn't changed.`
        : clear
          ? "Crop cleared: your PC reads the whole PDF."
          : "Every section is ticked, so there's nothing to crop: your PC reads the whole PDF.",
      "ok",
    );
  });
}

function saveParts(): Promise<void> {
  return run(async () => {
    const s = src!;
    const files = await makeParts();
    const folder = splitFolder(s.pdfName);
    status(`Saving 1 of ${files.length} to Google Drive…`);
    const { names, link } = await s.save!(folder, files, (done) => status(`Saving ${Math.min(done + 1, files.length)} of ${files.length} to Google Drive…`));
    s.saved?.();
    saved = true;
    ui.status.replaceChildren(
      `Saved ${names.length} PDF${names.length === 1 ? "" : "s"} to inbox/${folder} in your library. Your PC adds them to Library › To file within a minute or so.${s.saved ? " Marked done on the To split list." : ""} `,
      ...(link ? [el("a", { href: link, target: "_blank", rel: "noopener", textContent: "Open the folder" })] : []),
    );
    ui.status.dataset.kind = "ok";
    if (s.moveOriginal && !ui.move.hidden && ui.moveBox.checked) {
      try {
        await s.moveOriginal();
        ui.status.append(" Your PC moves the original PDF to Originals (pre-split), out of the library.");
      } catch (e) {
        ui.status.append(` The original stays in the library: couldn't ask your PC to move it (${(e as Error).message}).`);
      }
    }
    if (s.collect && names.length > 1) offerCollection(names.map((n) => `inbox/${folder}/${n}`));
  });
}

/** Asks whether to keep the saved pieces together as a collection, named after the whole PDF to begin with. */
function offerCollection(paths: string[]): void {
  offered = paths;
  ui.collectAsk.textContent = `Keep these ${paths.length} pieces together? As movements of one work (one Library row that opens to them), or as a collection in Library › Setlists.`;
  ui.collectName.value = src?.title ?? "";
  ui.collect.hidden = false;
  ui.collect.scrollIntoView({ block: "nearest" });
}

function hideCollect(): void {
  offered = null;
  if (ui) ui.collect.hidden = true;
}

function makeCollection(asWork: boolean): void {
  const name = ui.collectName.value.trim();
  if (!name) return ui.collectName.focus();
  if (!offered || !src?.collect) return;
  const said = src.collect(name, offered, asWork);
  hideCollect();
  ui.status.append(` ${said}`); // after the save's line, which keeps its link to the folder
  ui.status.dataset.kind = "ok";
}

function downloadParts(): Promise<void> {
  return run(async () => {
    const s = src!;
    const files = await makeParts();
    let blob: Blob;
    let name: string;
    if (files.length === 1) {
      blob = new Blob([files[0].bytes as Uint8Array<ArrayBuffer>], { type: "application/pdf" });
      name = files[0].name;
    } else {
      const { zipSync } = await import("fflate");
      const zip = zipSync(Object.fromEntries(files.map((f) => [f.name, [f.bytes, { level: 0 }]])));
      blob = new Blob([zip as Uint8Array<ArrayBuffer>], { type: "application/zip" });
      name = `${splitFolder(s.pdfName)}.zip`;
    }
    const a = el("a", { href: URL.createObjectURL(blob), download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    status(files.length === 1 ? `Downloaded ${name}.` : `Downloaded ${name} with ${files.length} PDFs.`, "ok");
  });
}

/** Opens the splitter on a PDF chosen from this device. Download only: it isn't in the library. */
export function splitLocalFile(file: File): Promise<void> {
  return openSplitter({ pdfName: file.name, title: stemOf(file.name), load: () => file.arrayBuffer() });
}
