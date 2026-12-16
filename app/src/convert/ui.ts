/**
 * Import › Convert: queue PDFs approved in PDF review for your PC, follow the queue, and review each MusicXML.
 * The conversion itself (homr, which needs the PC's graphics card) runs there with `lento-library convert`;
 * this tab writes the small request files it picks up and shows what is waiting and what is done. It also loads the
 * library index for the whole Import screen (import/ui.ts reads it through currentIndex).
 */
import { $, store } from "../core/app";
import { library, libraryChanged, onLibraryChanged, reconvertHere, requestedHere, reviewedHere } from "../core/library/connection";
import { timed } from "../core/perf";
import type { LibraryFile, LibraryIndex, Piece } from "../core/library/model";
import { approvedWord, flatOut, fold, isOutOfCredits, musicxmlOf, pcOnline, pcSeen, requestName, requestNameOf, type PcStatus } from "../core/library/model";
import { applyPriority, buildQueue, duration, item, namesOf, tidyPriority, type Names, type QueueItem } from "./queue";
import type { ReviewItem } from "./review";
import { REJECT_NOTE, saveVerdict, type Verdict } from "./verdict";
import { flagged, isFlagged, maySplit, recentlyDone, setSplit, type SplitEntry, type SplitList } from "./split-list";
import { changeSplit, currentSplit, onSplitChanged, splitSyncNote, syncSplit } from "./split-store";
import { lastPc, secondsAgo } from "../core/pc";
import type { Cut } from "../split/plan";
import { initScan, openScan, renderScan } from "./split-scan-ui";
import { scanBadge } from "./scan-grade";
import { approvedHere, deletedHere } from "../import/approved";
import { isApproved, sourceLabel, tidyApproved } from "../import/stage";
import { renderLive } from "./live";
import { bindOrder, fileKeys, order, qualityRank, qualityVerdict, type Keys } from "../import/order";
import { cropLine, openCrop } from "../import/crop";
import { closeOnBackdrop } from "../core/backdrop";

const SHOWN = 200;
const PDF_KEYS = fileKeys<{ piece: Piece; file: LibraryFile }>();

const ui = {
  refresh: $<HTMLButtonElement>("cv-refresh"),
  search: $<HTMLInputElement>("cv-search"),
  status: $("cv-status"),
  pc: $("cv-pc"),
  setupHint: $("cv-setup-hint"),
  counts: $("cv-counts"),
  all: $<HTMLButtonElement>("cv-all"),
  none: $<HTMLButtonElement>("cv-none"),
  go: $<HTMLButtonElement>("cv-go"),
  todo: $<HTMLUListElement>("cv-todo"),
  tabPick: $<HTMLButtonElement>("cv-tab-pick"),
  tabQueue: $<HTMLButtonElement>("cv-tab-queue"),
  tabReview: $<HTMLButtonElement>("cv-tab-review"),
  reviews: $("cv-reviews"),
  rvFilter: $<HTMLSelectElement>("cv-rv-filter"),
  sort: $<HTMLSelectElement>("cv-sort"),
  check: $<HTMLSelectElement>("cv-check"),
  rvSort: $<HTMLSelectElement>("cv-rv-sort"),
  rvCheck: $<HTMLSelectElement>("cv-rv-check"),
  rvNoSplit: $<HTMLInputElement>("cv-rv-nosplit"),
  rvList: $<HTMLUListElement>("cv-rv-list"),
  rvAll: $<HTMLButtonElement>("cv-rv-all"),
  rvRejected: $<HTMLButtonElement>("cv-rv-rejected"),
  rvNone: $<HTMLButtonElement>("cv-rv-none"),
  rvActs: $("cv-rv-acts"),
  rvCount: $("cv-rv-count"),
  rvApprove: $<HTMLButtonElement>("cv-rv-approve"),
  rvReject: $<HTMLButtonElement>("cv-rv-reject"),
  rvRedo: $<HTMLButtonElement>("cv-rv-redo"),
  splitOpen: $<HTMLButtonElement>("cv-split-open"),
  split: $<HTMLDialogElement>("cv-split"),
  splitTitle: $("cv-split-title"),
  splitList: $<HTMLUListElement>("cv-split-list"),
  splitNote: $("cv-split-note"),
  originals: $("cv-originals"),
  originalsGo: $<HTMLButtonElement>("cv-originals-go"),
  originalsNote: $("cv-originals-note"),
  splitFile: $<HTMLInputElement>("cv-split-file"),
  pick: $("cv-pick"),
  queue: $("cv-queue"),
  qBatch: $("cv-q-batch"),
  qBatchText: $("cv-q-batch-text"),
  qEta: $("cv-q-eta"),
  qBatchBar: $<HTMLProgressElement>("cv-q-batch-bar"),
  qNow: $<HTMLUListElement>("cv-q-now"),
  qNext: $<HTMLOListElement>("cv-q-next"),
  qPickupBox: $("cv-q-pickup-box"),
  qPickup: $<HTMLUListElement>("cv-q-pickup"),
  qRecent: $<HTMLUListElement>("cv-q-recent"),
  qFlat: $("cv-q-flat"),
  qAll: $<HTMLButtonElement>("cv-q-all"),
  qNone: $<HTMLButtonElement>("cv-q-none"),
  qRemove: $<HTMLButtonElement>("cv-q-remove"),
  failedBox: $<HTMLDetailsElement>("cv-failed-box"),
  failedTitle: $("cv-failed-title"),
  failed: $<HTMLUListElement>("cv-failed"),
  failedAll: $<HTMLButtonElement>("cv-failed-all"),
  retry: $<HTMLButtonElement>("cv-retry"),
};

type Item = { piece: Piece; file: LibraryFile };
let index: LibraryIndex | null = null;
let names: Names = new Map();
let pc: PcStatus | null = null; // the watcher's last status
const removedHere = new Set<string>(); // PDF names taken off the queue on this device (until the index says so too)
const qSelected = new Set<string>(); // PDF names ticked in the Queue tab
const PRIO_KEY = "convert.priority";
let prioritized: Record<string, string> = store.get<Record<string, string>>(PRIO_KEY) ?? {}; // Prioritize pressed here: PDF name -> when
let removable: string[] = []; // the PDF names that have a checkbox right now
const selected = new Map<string, Item>(); // by request file name
const pickOrder = bindOrder("convert", ui.sort, ui.check, "az", () => render());
const retrySel = new Map<string, Item>(); // failed ones ticked for "Try again", kept apart from the main selection

function status(text: string, kind: "info" | "error" = "info"): void {
  ui.status.textContent = text;
  ui.status.dataset.kind = kind;
}

function li(text: string, sub?: string): HTMLLIElement {
  const li = document.createElement("li");
  const b = document.createElement("span");
  b.textContent = text;
  li.append(b);
  if (sub) {
    const s = document.createElement("small");
    s.textContent = sub;
    li.append(s);
  }
  return li;
}

function label(it: Item): [string, string] {
  const ed = it.file.edition || it.file.variant;
  return [it.piece.title, [it.piece.composer, ed].filter(Boolean).join(" · ")];
}

/** Why the PC's last try failed, if it said: from library.json, or from the watcher's recent results. */
function reason(it: Item): string {
  if (it.file.convert_error) return it.file.convert_error;
  const r = pc?.results ? [...pc.results].reverse().find((x) => x.pdf === it.file.name && !x.ok) : undefined;
  return r?.error ?? "";
}

/** A row with a checkbox that adds the item to `sel` (by request file name). */
function checkRow(it: Item, sel: Map<string, Item>, sub: string, onChange: () => void, warn = ""): HTMLLIElement {
  const [t] = label(it);
  const row = li(t, sub);
  const scan = scanBadge(it.file);
  if (scan) {
    row.firstElementChild?.append(Object.assign(document.createElement("span"), { className: `rv-badge scan-${scan.grade}`, textContent: scan.label }));
    if (scan.grade !== "good" && scan.note)
      row.append(Object.assign(document.createElement("small"), { className: "cv-scan-note", textContent: scan.note }));
  }
  if (warn) row.append(Object.assign(document.createElement("small"), { className: "cv-reason", textContent: warn }));
  // the same split hint as PDF review: flagged To split, or the PC counted several pieces in it
  const split = splitHint(it);
  if (split) {
    row.firstElementChild?.append(Object.assign(document.createElement("span"), { className: "rv-badge split", textContent: split[0] }));
    row.append(Object.assign(document.createElement("small"), { className: "cv-split-note", textContent: split[1] }));
  }
  const cropped = cropLine(it.file);
  if (cropped) row.append(Object.assign(document.createElement("small"), { className: "cv-crop-note", textContent: cropped }));
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = sel.has(requestName(it.file));
  box.setAttribute("aria-label", `Convert ${t}`);
  box.addEventListener("change", () => {
    if (box.checked) sel.set(requestName(it.file), it);
    else sel.delete(requestName(it.file));
    onChange();
  });
  const lab = document.createElement("label");
  lab.className = "cv-row";
  lab.append(box, ...Array.from(row.childNodes));
  // choose which part of the PDF the PC converts (a temporary copy is read; the PDF stays as it is)
  const crop = Object.assign(document.createElement("button"), { type: "button", className: "cv-crop", textContent: cropped ? "Crop ✓" : "Crop" });
  crop.title = "Crop score area: choose the part of the PDF to convert";
  crop.setAttribute("aria-label", `Crop score area of ${t}`);
  crop.addEventListener("click", () => void cropFile(it));
  // a book of several pieces: the same splitter as To split and PDF review
  const splitBtn = Object.assign(document.createElement("button"), { type: "button", className: "cv-split", textContent: "Split" });
  splitBtn.title = "Split this PDF into separate pieces";
  splitBtn.setAttribute("aria-label", `Split ${t}`);
  splitBtn.addEventListener("click", () => void openSplit(it.piece, it.file, { piece: it.piece.id, pdf: it.file.name, title: t }));
  const acts = Object.assign(document.createElement("span"), { className: "cv-row-acts" });
  acts.append(crop, splitBtn);
  // the title and notes open the piece's window, as in the Library; the checkbox alone ticks it
  const info = Object.assign(document.createElement("button"), { type: "button", className: "cv-row-info" });
  info.setAttribute("aria-label", `Details of ${t}`);
  info.title = "Show this piece's details";
  info.append(...Array.from(lab.childNodes).filter((n) => n !== box));
  info.addEventListener("click", () => void openPiece(it.piece));
  lab.replaceChildren(box);
  row.replaceChildren(lab, info, acts);
  return row;
}

/** [badge, note] when this PDF may hold several pieces (on the To split list, or the PC counted 2+), else null. */
function splitHint(it: Item): [string, string] | null {
  const l = currentSplit();
  const n = it.file.split_pieces ?? 0;
  if (!maySplit(l, it.piece.id, it.file.name, n)) return null;
  if (isFlagged(l, it.piece.id, it.file.name))
    return ["Flagged to split", "On your To split list: split it before converting, so each piece gets its own MusicXML."];
  return [`${n} pieces?`, `Looks like ${n} pieces in one PDF. Split it before converting, so each piece gets its own MusicXML.`];
}

/** The piece's window from the Library (its module loads the first time). */
async function openPiece(p: Piece): Promise<void> {
  try {
    const { showPiece } = await import("../library/ui");
    showPiece(p);
  } catch (e) {
    status(`Couldn't open the piece's details: ${(e as Error).message}`, "error");
  }
}

async function cropFile(it: Item): Promise<void> {
  try {
    await openCrop(it.piece, it.file, (said) => {
      status(said);
      render();
    });
  } catch (e) {
    status(`Couldn't open the crop window: ${(e as Error).message}`, "error");
  }
}

/** Keeps only the selected items still on offer, matched by file name (rows are rebuilt on every render). */
function prune(sel: Map<string, Item>, offer: Item[]): void {
  const open = new Map(offer.map((it) => [requestName(it.file), it] as const));
  for (const k of [...sel.keys()]) {
    const it = open.get(k);
    if (it) sel.set(k, it);
    else sel.delete(k);
  }
}

function render(): void {
  if (!index) return;
  const mine = requestedHere.all();
  const approved = approvedHere.all();
  const gone = deletedHere.all();
  let inReview = 0;
  const todo: Item[] = [];
  const failed: Item[] = [];
  const waiting: Item[] = [];
  let done = 0;
  for (const piece of index.pieces)
    for (const file of piece.files) {
      if (file.kind !== "pdf" || file.name in gone) continue; // deleted in PDF review, the index not caught up yet
      const xml = musicxmlOf(file);
      if (xml) done++;
      else if ((file.requested || mine.has(requestName(file))) && !removedHere.has(file.name)) waiting.push({ piece, file });
      else if (file.convert_failed) failed.push({ piece, file }); // set apart, so "Select all shown" can't pick them
      else if (file.from !== "musescore" && !isApproved(file, approved)) inReview++; // still in PDF review
      else todo.push({ piece, file });
    }
  const q = fold(ui.search.value.trim());
  const match = (it: Item) => !q || fold(`${it.piece.title} ${it.piece.composer}`).includes(q);
  const shown = order(todo.filter(match), pickOrder.sort, pickOrder.check, PDF_KEYS);
  // set first, so "Select all shown" works even if drawing below were to fail
  allVisible = shown.slice(0, SHOWN); // the rows on screen, not every match
  prune(selected, todo);
  prune(retrySel, failed);
  updateGo();

  ui.counts.textContent =
    `${todo.length} approved PDFs to convert · ${waiting.length} waiting for your PC · ${done} converted` +
    (failed.length ? ` · ${failed.length} failed` : "") +
    (inReview ? ` · ${inReview} still in PDF review` : "") +
    (pickOrder.check !== "all" && todo.length ? ` · ${shown.length} match the filter` : "");
  ui.todo.replaceChildren(...allVisible.map((it) => checkRow(it, selected, label(it)[1], updateGo)));
  if (shown.length > SHOWN) ui.todo.append(li(`…and ${shown.length - SHOWN} more. Search to narrow the list.`));
  if (!todo.length)
    ui.todo.append(li(inReview ? "Nothing approved to convert. Approve PDFs in PDF review and they show up here." : failed.length ? "Every other PDF has MusicXML." : "Every PDF in the library has MusicXML."));

  const failedShown = order(failed.filter(match), pickOrder.sort, pickOrder.check, PDF_KEYS);
  ui.failedBox.hidden = !failed.length;
  ui.failedTitle.textContent = `Failed on your PC (${failed.length})`;
  allFailed = failedShown.slice(0, SHOWN);
  ui.failed.replaceChildren(
    ...allFailed.map((it) => checkRow(it, retrySel, label(it)[1], updateGo, reason(it) ? `Failed: ${reason(it)}` : "Failed (no reason given)")),
  );
  if (failed.length && !failedShown.length) ui.failed.append(li("None match the search or filter."));
  if (failedShown.length > SHOWN) ui.failed.append(li(`…and ${failedShown.length - SHOWN} more. Search to narrow the list.`));

  ui.tabQueue.textContent = waiting.length ? `Queue (${waiting.length})` : "Queue";
  renderReviews();
}

// ---- the Review tab ----

/** Every converted score, with the PDF it came from. MuseScore exports are exact, and MusicXML added by hand counts
 * as approved (the PC's index marks it so), so neither is listed, unless a hand-added one was rejected here before.
 * A PDF the PC made from the MusicXML isn't a source to check against (or reconvert from), so its MusicXML is listed
 * alone. */
function conversions(): ReviewItem[] {
  const out: ReviewItem[] = [];
  for (const piece of index?.pieces ?? [])
    for (const file of piece.files) {
      if (file.from === "musescore") continue;
      if (file.made_by === "added" && file.review !== "rejected") continue;
      if (file.kind === "pdf" && file.musicxml && file.rendered) out.push({ piece, pdf: null, xml: musicxmlOf(file)! });
      else if (file.kind === "pdf" && file.musicxml) out.push({ piece, pdf: file, xml: musicxmlOf(file)! });
      else if (file.kind === "musicxml") out.push({ piece, pdf: null, xml: file });
    }
  return out;
}

/** Asked to be converted again, and the PC hasn't finished yet: its old verdict no longer counts. */
const reconverting = (it: ReviewItem, here: Record<string, string>) => !!it.pdf && (!!it.pdf.requested || !!here[it.pdf.name]);
const verdict = (it: ReviewItem, mine: Record<string, string>, here: Record<string, string> = {}) =>
  reconverting(it, here) ? "" : (mine[it.xml.name] ?? it.xml.review ?? "");
/** Converted scores: judged by the converter's own check, dated by when the MusicXML arrived. */
const REVIEW_KEYS: Keys<ReviewItem> = {
  title: (it) => it.piece.title,
  date: (it) => it.pdf?.musicxml_discovered ?? it.xml.discovered ?? it.piece.discovered ?? "",
  verdict: (it) => qualityVerdict(it.xml),
  rank: (it) => qualityRank(it.xml),
};
const rvOrder = bindOrder("converted", ui.rvSort, ui.rvCheck, "worst", () => renderReviews());
// "Hide possible splits": kept on this device, like the Sort and Check choices
const NOSPLIT = "import.nosplit.converted";
ui.rvNoSplit.checked = store.get<boolean>(NOSPLIT) === true;
ui.rvNoSplit.addEventListener("change", () => {
  store.set(NOSPLIT, ui.rvNoSplit.checked);
  renderReviews();
});

const rvSelected = new Map<string, ReviewItem>(); // ticked in the Review tab, by MusicXML name
let rvList: ReviewItem[] = []; // every conversion the filter and search show (the first SHOWN have rows)
let redoArmed = false; // Reconvert of scores that weren't rejected needs a second tap
let rvBusy = false;

/** Forgets Reconvert requests made here once an index built after them no longer marks the PDF requested. */
function tidyReconvert(all: ReviewItem[]): Record<string, string> {
  const here = reconvertHere.all();
  const built = Date.parse(index?.generated ?? "") || 0;
  const pdfs = new Map(all.filter((it) => it.pdf).map((it) => [it.pdf!.name, it.pdf!] as const));
  let changed = false;
  for (const [name, at] of Object.entries(here)) {
    const f = pdfs.get(name);
    if (!f || (!f.requested && built > Date.parse(at))) {
      delete here[name];
      changed = true;
    }
  }
  if (changed) reconvertHere.save(here);
  return here;
}

/** Why the PC's latest try at this PDF failed, if it was Flat running out of credits (else ""). */
function flatFailed(pdf: string): string {
  const r = pc?.results ? [...pc.results].reverse().find((x) => x.pdf === pdf) : undefined;
  return r && !r.ok && isOutOfCredits(r.error) ? (r.error ?? "") : "";
}

function flatBadge(why: string): HTMLSpanElement {
  return Object.assign(document.createElement("span"), { className: "rv-badge flat-out", textContent: "Flat: out of credits", title: why });
}

/** The Queue's banner while Flat is out of credits on the PC. */
function renderFlatFlag(): void {
  const f = flatOut(pc);
  ui.qFlat.hidden = !f;
  if (!f) return;
  const when = f.since ? ago(f.since) : "";
  ui.qFlat.textContent =
    `Flat is out of credits${when ? ` (ran out ${when}${f.pdf ? `, on ${item(f.pdf, names).title}` : ""})` : ""}. ` +
    "Your PC skips Flat for now: PDFs go to the next engine in Settings, and anything sent to Flat fails at once instead of waiting. " +
    "Buy a page pack at flat.io, then press Try Flat again in Settings › PDF conversion engines (your PC also notices new credits by itself within 10 minutes).";
}

function renderReviews(): void {
  const mine = reviewedHere.all();
  const all = conversions();
  // forget local verdicts once the index has them too
  let tidy = false;
  for (const it of all)
    if (mine[it.xml.name] && mine[it.xml.name] === it.xml.review) {
      delete mine[it.xml.name];
      tidy = true;
    }
  if (tidy) reviewedHere.save(mine);
  const here = tidyReconvert(all);
  const todo = all.filter((it) => !verdict(it, mine, here) && !reconverting(it, here)).length;
  ui.tabReview.textContent = todo ? `Review (${todo})` : "Review";
  renderSplitButton();
  if (ui.reviews.hidden) return;
  void timed("review-list", () => drawReviews(all, mine, here));
}

function drawReviews(all: ReviewItem[], mine: Record<string, string>, here: Record<string, string>): void {
  const want = ui.rvFilter.value;
  const q = fold(ui.search.value.trim());
  const l = currentSplit();
  const toSplit = (it: ReviewItem) => !!it.pdf && isFlagged(l, it.piece.id, it.pdf.name);
  const hide = ui.rvNoSplit.checked;
  const v = (it: ReviewItem) => verdict(it, mine, here);
  let hidden = 0;
  const list = order(
    all.filter((it) => {
      if (!(want === "all" || (want === "todo" ? !v(it) : v(it) === want)) || (q && !fold(`${it.piece.title} ${it.piece.composer}`).includes(q))) return false;
      if (hide && it.pdf && maySplit(l, it.piece.id, it.pdf.name, it.pdf.split_pieces)) {
        hidden++;
        return false;
      }
      return true;
    }),
    rvOrder.sort,
    rvOrder.check,
    REVIEW_KEYS,
  ).sort((a, b) => Number(reconverting(a, here)) - Number(reconverting(b, here)) || Number(toSplit(a)) - Number(toSplit(b))); // stable: keeps the order chosen
  rvList = list.filter((it) => !reconverting(it, here));
  // keep only what is still on show, so a batch button never acts on something out of sight
  const open = new Map(rvList.map((it) => [it.xml.name, it] as const));
  for (const k of [...rvSelected.keys()]) {
    const it = open.get(k);
    if (it) rvSelected.set(k, it);
    else rvSelected.delete(k);
  }
  const rows = list.slice(0, SHOWN).map((it, i) => {
    const redo = reconverting(it, here);
    const made = sourceLabel(it.pdf ?? it.xml);
    const row = li(it.piece.title, [it.piece.composer, it.xml.edition || it.xml.variant, made].filter(Boolean).join(" · "));
    const verdictNow = v(it);
    const badge = redo ? "reconverting" : verdictNow || (it.xml.quality === "UNRELIABLE" ? "unreliable" : it.xml.quality === "REVIEW" ? "review" : "");
    const n = it.pdf?.split_pieces ?? 0;
    if (toSplit(it) || (it.pdf && n >= 2 && maySplit(l, it.piece.id, it.pdf.name, n)))
      row.firstElementChild?.append(Object.assign(document.createElement("span"), { className: "rv-badge split", textContent: toSplit(it) ? "To split" : `${n} pieces?` }));
    const scan = scanBadge(it.pdf);
    if (scan && scan.grade !== "good")
      row.firstElementChild?.append(Object.assign(document.createElement("span"), { className: `rv-badge scan-${scan.grade}`, textContent: scan.label, title: scan.note }));
    const flatErr = !redo && it.pdf ? flatFailed(it.pdf.name) : "";
    if (flatErr) row.firstElementChild?.append(flatBadge(flatErr));
    if (badge) {
      const b = Object.assign(document.createElement("span"), {
        className: `rv-badge ${badge}`,
        textContent: { approved: approvedWord(it.pdf ?? it.xml), rejected: "Rejected", unreliable: "Likely wrong", review: "Check", reconverting: "Reconverting" }[badge] ?? badge,
      });
      row.firstElementChild?.append(b);
    }
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "cv-rv-box";
    box.checked = rvSelected.has(it.xml.name);
    box.disabled = redo; // waiting for the PC: nothing to approve or reject yet
    box.setAttribute("aria-label", `Select ${it.piece.title}`);
    box.addEventListener("change", () => {
      if (box.checked) rvSelected.set(it.xml.name, it);
      else rvSelected.delete(it.xml.name);
      redoArmed = false;
      updateRvActs();
    });
    const lab = document.createElement("label");
    lab.className = "cv-row";
    lab.append(box, ...Array.from(row.childNodes));
    const open = Object.assign(document.createElement("button"), { type: "button", className: "cv-rv-open", textContent: "Review" });
    open.setAttribute("aria-label", `Review ${it.piece.title}`);
    open.addEventListener("click", () => void openAt(list, i));
    row.replaceChildren(lab, open);
    return row;
  });
  ui.rvList.replaceChildren(...rows);
  if (list.length > SHOWN) ui.rvList.append(li(`…and ${list.length - SHOWN} more. Search to narrow the list.`));
  if (hidden) ui.rvList.append(li(`${hidden} possible split${hidden === 1 ? "" : "s"} hidden.`));
  else if (!list.length) ui.rvList.append(li(want === "todo" ? (all.length ? "Nothing left to review." : "No conversions yet.") : "None."));
  updateRvActs();
}

/** The batch buttons: shown while anything is ticked, with how many each one would act on. */
function updateRvActs(): void {
  const n = rvSelected.size;
  const pdfs = [...rvSelected.values()].filter((it) => it.pdf).length;
  ui.rvActs.hidden = n === 0;
  ui.rvNone.disabled = n === 0 || rvBusy;
  ui.rvAll.disabled = !rvList.length || rvBusy;
  ui.rvCount.textContent = `${n} selected`;
  ui.rvApprove.textContent = `Approve ${n}`;
  ui.rvReject.textContent = `Reject ${n}`;
  ui.rvRedo.textContent = redoArmed ? `Sure? Reconvert ${pdfs}` : `Reconvert ${pdfs}`;
  ui.rvApprove.disabled = ui.rvReject.disabled = n === 0 || rvBusy;
  ui.rvRedo.disabled = pdfs === 0 || rvBusy;
}

/** Ticks every conversion on show (not only the first rows drawn). */
function selectAllReviews(): void {
  for (const it of rvList) rvSelected.set(it.xml.name, it);
  redoArmed = false;
  for (const b of ui.rvList.querySelectorAll<HTMLInputElement>(".cv-rv-box")) if (!b.disabled) b.checked = true;
  updateRvActs();
}

/** Shows the rejected conversions (if the filter hid them) and ticks them all, ready for Reconvert. */
function selectRejected(): void {
  if (ui.rvFilter.value !== "rejected" && ui.rvFilter.value !== "all") ui.rvFilter.value = "rejected";
  renderReviews();
  const mine = reviewedHere.all();
  const here = reconvertHere.all();
  const rejected = rvList.filter((it) => verdict(it, mine, here) === "rejected");
  for (const it of rejected) rvSelected.set(it.xml.name, it);
  redoArmed = false;
  renderReviews();
  status(rejected.length ? `Selected ${rejected.length} rejected conversion${rejected.length > 1 ? "s" : ""}.` : "Nothing rejected to select.");
}

/** Approves or rejects every ticked conversion as it is (no fixes, no note), one small file each. */
async function batchVerdict(v: Verdict): Promise<void> {
  const lib = library();
  const items = [...rvSelected.values()];
  if (!lib || !items.length || rvBusy) return;
  rvBusy = true;
  updateRvActs();
  const word = v === "approved" ? "Approv" : "Reject";
  let done = 0;
  try {
    for (const it of items) {
      status(`${word}ing ${done + 1} of ${items.length}…`);
      await saveVerdict(lib, it.piece, it.xml, v);
      rvSelected.delete(it.xml.name);
      done++;
    }
    status(`${word}ed ${done}.${v === "rejected" ? ` ${REJECT_NOTE}` : ""}`);
  } catch (e) {
    status(`${word}ed ${done} of ${items.length}, then: ${(e as Error).message}`, "error");
  } finally {
    rvBusy = false;
    redoArmed = false;
    renderReviews();
  }
}

/**
 * Asks the PC to convert the ticked PDFs again. It sets the old MusicXML aside (as <name>.prev) first, and puts it
 * back if the new conversion fails, so nothing is lost. Scores that weren't rejected take a second tap.
 */
async function batchReconvert(): Promise<void> {
  const lib = library();
  const items = [...rvSelected.values()].filter((it) => it.pdf);
  if (!lib || !items.length || rvBusy) return;
  const mine = reviewedHere.all();
  const kept = items.filter((it) => verdict(it, mine) !== "rejected").length;
  if (kept && !redoArmed) {
    redoArmed = true;
    updateRvActs();
    status(`${kept} of these ${kept > 1 ? "weren't" : "wasn't"} rejected. Reconverting replaces ${kept > 1 ? "their" : "its"} MusicXML and any fixes (the old one is kept as .prev). Tap again to go ahead.`, "error");
    return;
  }
  rvBusy = true;
  redoArmed = false;
  updateRvActs();
  status(`Asking your PC to reconvert ${items.length}…`);
  try {
    await lib.requestConversion(items.map((it) => ({ piece: it.piece, file: it.pdf! })), new Date(), true);
    const here = reconvertHere.all();
    const at = new Date().toISOString();
    const verdicts = reviewedHere.all();
    for (const it of items) {
      here[it.pdf!.name] = at;
      delete verdicts[it.xml.name];
      rvSelected.delete(it.xml.name);
    }
    reconvertHere.save(here);
    reviewedHere.save(verdicts);
    libraryChanged();
    status(`Queued ${items.length} to reconvert. Your PC sets the old MusicXML aside and converts them again; they come back here to review. The Queue tab shows progress.`);
    void loadPc();
  } catch (e) {
    status((e as Error).message, "error");
  } finally {
    rvBusy = false;
    renderReviews();
  }
}

// ---- the To split list (in the Review tab) ----

function splitRow(e: SplitEntry): HTMLLIElement {
  const done = e.state === "done";
  const when = new Date(done ? e.at : e.flagged).toLocaleDateString();
  const row = li(e.title, `${e.pdf} · ${done ? "split" : "flagged"} ${when}`);
  if (done) row.className = "done";
  const acts = Object.assign(document.createElement("span"), { className: "cv-split-acts" });
  const btn = (text: string, aria: string, fn: () => void) => {
    const b = Object.assign(document.createElement("button"), { type: "button", textContent: text });
    b.setAttribute("aria-label", `${aria} ${e.title}`);
    b.addEventListener("click", fn);
    acts.append(b);
  };
  const piece = index?.pieces.find((p) => p.id === e.piece);
  const file = piece?.files.find((f) => f.name === e.pdf);
  if (!done && piece && file) {
    btn("Split", "Split", () => void openSplit(piece, file, e));
    btn("PDF", "Open the PDF of", () => void openPdf(piece, file));
  }
  if (done) btn("Undo", "Put back on the list:", () => {
    changeSplit((l) => setSplit(l, e.piece, e.pdf, e.title, "flagged"));
    // not in the library any more: it was moved to Originals (pre-split) after the split, so ask for it back
    if (index && !file) void library()?.originalRequest("put-back", e.piece, e.pdf).then(
      () => status(`Your PC puts ${e.pdf} back in the library from Originals (pre-split). It shows here after the next Refresh.`),
      (err) => status(`Couldn't ask your PC to put it back: ${(err as Error).message}`, "error"),
    );
  });
  else {
    btn("Done", "Mark as split:", () => changeSplit((l) => setSplit(l, e.piece, e.pdf, e.title, "done")));
    btn("Unflag", "Take off the list:", () => changeSplit((l) => setSplit(l, e.piece, e.pdf, e.title, "off")));
  }
  row.append(acts);
  return row;
}

/**
 * Opens the splitter (its own module, loaded now) on a flagged PDF, or one the PC's scan suggested (with the cuts it
 * found already in place); saving marks it done.
 */
export async function openSplit(piece: Piece, file: LibraryFile, e: Pick<SplitEntry, "piece" | "pdf" | "title">, cuts?: Cut[]): Promise<void> {
  const lib = library();
  if (!lib) return;
  try {
    const [{ openSplitter }, { changeLists }, { createSetlist, waitingEntry }, { changeWorks }, { createWork }] = await Promise.all([
      import("../split/ui"),
      import("../core/library/lists-store"),
      import("../core/library/lists"),
      import("../core/library/works-store"),
      import("../core/library/works"),
    ]);
    await openSplitter({
      pdfName: file.name,
      title: piece.title || e.title,
      composer: piece.composer,
      cuts,
      load: () => lib.downloadPdf(piece, file),
      save: (folder, files, progress) => lib.saveSplit(folder, files, progress),
      saved: () => changeSplit((l) => setSplit(l, e.piece, e.pdf, e.title, "done")),
      moveOriginal: () => lib.originalRequest("move", e.piece, e.pdf),
      // a collection is a Library setlist; the pieces wait in it as inbox files until the PC files them
      collect: (name, paths, asWork) => {
        if (asWork) {
          changeWorks((w) => createWork(w, name, paths.map(waitingEntry)).works);
          return `Work “${name.trim()}” made: once your PC files the pieces, the Library shows it as one row that opens to its ${paths.length} movements.`;
        }
        changeLists((l) => createSetlist(l, name, paths.map(waitingEntry)).lists);
        return `Collection “${name.trim()}” made: find it in Library › Setlists. Its pieces open from there once they're filed.`;
      },
    });
  } catch (err) {
    status(`Couldn't open the splitter: ${(err as Error).message}`, "error");
  }
}

async function openPdf(piece: Piece, file: LibraryFile): Promise<void> {
  const lib = library();
  if (!lib) return;
  const w = window.open("", "_blank"); // opened during the tap, so the browser doesn't block it
  try {
    const { link } = await lib.open(piece, file, false);
    if (!link) throw new Error("no link");
    if (w) w.location.href = link;
    else window.open(link, "_blank");
  } catch {
    w?.close();
    status("Couldn't open the PDF (offline?).", "error");
  }
}

/** The button in the Review tab that opens the To split screen, with how many are waiting. */
function renderSplitButton(): void {
  const l = currentSplit();
  const n = flagged(l).length;
  ui.splitOpen.hidden = false; // always there: it also splits a PDF from this device
  ui.splitOpen.textContent = n ? `To split (${n})` : "To split";
}

/** The To split screen: drawn only while it's open. */
function renderSplit(): void {
  if (!ui.split.open) return;
  const l = currentSplit();
  const todo = flagged(l);
  const done = recentlyDone(l);
  ui.splitTitle.textContent = todo.length ? `To split (${todo.length})` : "To split";
  ui.splitList.replaceChildren(...todo.map(splitRow), ...done.map(splitRow));
  if (!todo.length) ui.splitList.prepend(li(done.length ? "Nothing left to split." : "Nothing flagged. Flag a PDF from its review window."));
  ui.splitNote.textContent = splitSyncNote();
  renderOriginals(l);
}

// ---- originals of PDFs already split, still in the library (a one-time tidy; new splits move theirs) ----

let originalsArmed = false;

/** PDFs marked split whose original is still in the library index. */
function splitOriginals(l: SplitList): SplitEntry[] {
  if (!index) return [];
  const have = new Set(index.pieces.flatMap((p) => p.files.map((f) => `${p.id}/${f.name}`)));
  return Object.values(l.entries).filter((e) => e.state === "done" && have.has(`${e.piece}/${e.pdf}`));
}

function renderOriginals(l: SplitList): void {
  const n = splitOriginals(l).length;
  ui.originals.hidden = n === 0;
  if (!n) originalsArmed = false;
  ui.originalsGo.textContent = originalsArmed
    ? `Tap again to move ${n} PDF${n === 1 ? "" : "s"}`
    : `Move ${n} split original${n === 1 ? "" : "s"} out of the library`;
  ui.originalsGo.classList.toggle("danger", originalsArmed);
}

ui.originalsGo.addEventListener("click", async () => {
  const lib = library();
  if (!lib) return;
  const n = splitOriginals(currentSplit()).length;
  if (!originalsArmed) {
    originalsArmed = true; // a second tap goes ahead: moving many files at once deserves a look first
    renderOriginals(currentSplit());
    ui.originalsNote.textContent = `This moves the ${n} whole PDF${n === 1 ? "" : "s"} you already split, with their MusicXML, to Originals (pre-split) in your library folder. Nothing is deleted, and Undo on a row puts one back.`;
    return;
  }
  originalsArmed = false;
  ui.originalsGo.disabled = true;
  try {
    await lib.originalRequest("move-split");
    ui.originalsNote.textContent = `Asked your PC to move ${n} PDF${n === 1 ? "" : "s"}. They leave the library within a minute or so; press Refresh after that.`;
  } catch (e) {
    ui.originalsNote.textContent = `Couldn't ask your PC: ${(e as Error).message}`;
  } finally {
    ui.originalsGo.disabled = false;
    renderOriginals(currentSplit());
  }
});
onSplitChanged(() => {
  if (!ui.pick.hidden) render(); // To convert shows the split flag too
  renderSplit();
  renderScan();
  if (!ui.reviews.hidden) renderReviews();
  else renderSplitButton();
});
ui.splitOpen.addEventListener("click", () => {
  ui.split.showModal();
  renderSplit();
  openScan();
});
initScan({ index: () => index, split: (piece, file, e, cuts) => void openSplit(piece, file, e, cuts), pdf: (piece, file) => void openPdf(piece, file) });
$("cv-split-close").addEventListener("click", () => ui.split.close());
closeOnBackdrop(ui.split);

async function openAt(list: ReviewItem[], i: number): Promise<void> {
  try {
    const { openReview } = await import("./review");
    openReview(list, i, () => renderReviews());
  } catch (e) {
    status(`Couldn't open the review window: ${(e as Error).message}`, "error");
  }
}

let allFailed: Item[] = [];
let allVisible: Item[] = [];

function updateGo(): void {
  ui.go.textContent = selected.size ? `Queue ${selected.size} for my PC` : "Queue for my PC";
  ui.go.disabled = selected.size === 0;
  ui.retry.textContent = retrySel.size ? `Try ${retrySel.size} again on my PC` : "Try again on my PC";
  ui.retry.disabled = retrySel.size === 0;
}

function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

function showPc(s: PcStatus | null): void {
  pc = s;
  renderQueue();
  ui.pc.replaceChildren();
  const line = (text: string, cls = "") => {
    const p = document.createElement("p");
    p.textContent = text;
    if (cls) p.className = cls;
    ui.pc.append(p);
  };
  if (!s) {
    ui.pc.dataset.state = "none";
    line("Your PC's watcher hasn't run yet, so queued PDFs wait until you run \"lento-library convert\" there.");
    line('To convert automatically whenever the PC is on, run "lento-library watch --install" once in the library folder.', "hint");
    return;
  }
  const seen = pcSeen(s);
  ui.pc.dataset.state = seen === "on" ? s.state : seen === "late" ? "late" : "offline";
  if (seen === "off") line(`${s.pc || "Your PC"} is off or not watching (last seen ${ago(s.heartbeat)}). Queued PDFs convert when it's back.`);
  else if (seen === "late") line(`Haven't heard from ${s.pc || "your PC"} for ${ago(s.heartbeat).replace(" ago", "")}: Google Drive on it is most likely behind on uploading. Queued PDFs still convert.`);
  else if (s.state === "converting") {
    const now = (s.current_files ?? (s.current ? s.current.split(", ") : [])).map((n) => item(n, names).title).join(", ");
    line(`${s.pc || "Your PC"} is converting ${now}${s.queue.length ? `, ${s.queue.length} more after that` : ""}.`);
  }
  else if (s.state === "exporting") line(`${s.pc || "Your PC"} is exporting ${s.current} from MuseScore.`);
  else if (s.state === "organizing") line(`${s.pc || "Your PC"} is ${s.current || "filing new downloads"}. Queued PDFs convert after that.`);
  else if (s.state === "checking") line(`${s.pc || "Your PC"} is checking earlier conversions for broken slurs and lines${s.checked ? ` (${s.checked[0]} of ${s.checked[1]})` : ""}. New requests go first.`);
  else line(`${s.pc || "Your PC"} is ready, waiting for work (last check ${secondsAgo(s.heartbeat)}). New requests start within ${Math.round(s.interval_s || 30)} s.`);
  if (s.musescore === false) line("There are MuseScore files in the library, but MuseScore isn't installed on the PC. Install MuseScore 4 there and they'll be exported.", "hint");
  const recent = [...s.results].reverse().slice(0, 5);
  if (recent.length && ui.queue.hidden) line("Recent: " + recent.map((r) => `${item(r.pdf, names).title} ${r.ok ? "✓" : "failed"}`).join(" · "), "hint");
}

async function loadPc(): Promise<void> {
  const lib = library();
  if (!lib) return;
  try {
    const s = await lib.pcStatus();
    lastPc.save(s); // Settings → Your PC shows it at once
    showPc(s);
  } catch {
    ui.pc.dataset.state = "unknown";
    ui.pc.textContent = "Couldn't check on your PC (offline, or not signed in to Drive yet).";
  }
}

async function load(fromDrive: boolean): Promise<void> {
  const lib = library();
  ui.setupHint.hidden = !!lib;
  if (!lib) {
    status("Your library isn't connected yet.");
    return;
  }
  ui.refresh.disabled = true;
  try {
    if (fromDrive) status("Loading the library from Google Drive…");
    index = fromDrive ? await lib.loadIndex() : await lib.cachedIndex();
    names = namesOf(index);
    if (index) {
      approvedHere.save(tidyApproved(approvedHere.all(), index.pieces));
      deletedHere.tidy(index.pieces);
    }
    for (const fn of indexListeners) fn();
    if (!index) status("Press Refresh to load your library from Google Drive.");
    else {
      status(index.generated ? `Library index from ${new Date(index.generated).toLocaleString()}.` : "");
      render();
      if (fromDrive) {
        void syncSplit(true);
        libraryChanged();
        void loadPc();
      }
    }
  } catch (e) {
    status((e as Error).message, "error");
  } finally {
    ui.refresh.disabled = false;
  }
}

async function queue(sel: Map<string, Item> = selected): Promise<void> {
  const lib = library();
  if (!lib || !sel.size) return;
  const items = [...sel.values()];
  ui.go.disabled = ui.retry.disabled = true;
  status(`Queueing ${items.length} PDF${items.length > 1 ? "s" : ""}…`);
  try {
    await lib.requestConversion(items);
    const mine = requestedHere.all();
    for (const it of items) {
      mine.add(requestName(it.file));
      removedHere.delete(it.file.name); // queued again after being removed
    }
    requestedHere.save(mine);
    sel.clear();
    render();
    libraryChanged();
    status(`Queued ${items.length}. Your PC converts them when its watcher next looks (or run "lento-library convert" there). Press Refresh to see progress.`);
    void loadPc();
  } catch (e) {
    status((e as Error).message, "error");
    updateGo();
  }
}

// ---- the Queue tab ----

function queueRow(it: QueueItem, extra?: string): HTMLLIElement {
  return li(it.title, [it.sub, extra].filter(Boolean).join(" · "));
}

/** A queued piece with a checkbox, for "Remove from queue", and (unless it's next already) a Prioritize button. */
function pickRow(it: QueueItem, prefix = "", canPrioritize = true): HTMLLIElement {
  const row = queueRow({ ...it, title: prefix + it.title });
  if (prioritized[it.name]) row.firstElementChild?.append(Object.assign(document.createElement("span"), { className: "rv-badge imp-prio", textContent: "Prioritized" }));
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = qSelected.has(it.name);
  box.setAttribute("aria-label", `Select ${it.title}`);
  box.addEventListener("change", () => {
    if (box.checked) qSelected.add(it.name);
    else qSelected.delete(it.name);
    updateRemove();
  });
  const lab = document.createElement("label");
  lab.className = "cv-row";
  lab.append(box, ...Array.from(row.childNodes));
  row.replaceChildren(lab);
  row.classList.add("cv-pick");
  if (canPrioritize) {
    const up = Object.assign(document.createElement("button"), { type: "button", className: "cv-prio", textContent: "Prioritize" });
    up.setAttribute("aria-label", `Prioritize ${it.title}: convert it next`);
    up.addEventListener("click", () => void prioritize(it.name, up));
    row.append(up);
  }
  return row;
}

/** Puts a queued PDF next in line: shown at the top here at once, and the PC converts it after the one it's on. */
async function prioritize(name: string, btn: HTMLButtonElement): Promise<void> {
  const lib = library();
  const hit = names.get(name);
  if (!lib || !hit) return;
  btn.disabled = true;
  prioritized = { ...prioritized, [name]: new Date().toISOString() };
  store.set(PRIO_KEY, prioritized);
  renderQueue();
  try {
    const ok = await lib.prioritizeConversion(hit.piece, hit.file);
    status(
      ok
        ? `${hit.piece.title} goes next: your PC converts it as soon as the piece it's on now is done.`
        : `Couldn't move ${hit.piece.title} up from here: it was queued on the PC itself. Remove it and queue it again from here first.`,
      ok ? "info" : "error",
    );
    if (!ok) {
      delete prioritized[name];
      store.set(PRIO_KEY, prioritized);
      renderQueue();
    }
  } catch (e) {
    status((e as Error).message, "error");
  }
}

function updateRemove(): void {
  ui.qRemove.textContent = qSelected.size ? `Remove ${qSelected.size} from queue` : "Remove from queue";
  ui.qRemove.disabled = qSelected.size === 0;
  ui.qAll.disabled = removable.length === 0;
  ui.qNone.disabled = qSelected.size === 0;
}

async function removeSelected(): Promise<void> {
  const lib = library();
  const names = [...qSelected];
  if (!lib || !names.length) return;
  ui.qRemove.disabled = true;
  status(`Removing ${names.length} from the queue…`);
  try {
    const { removed, failed } = await lib.cancelConversion(names);
    const mine = requestedHere.all();
    const again = reconvertHere.all();
    for (const n of removed) {
      removedHere.add(n);
      qSelected.delete(n);
      mine.delete(requestNameOf(n));
      delete again[n]; // a Reconvert taken back: the score stays as it was
    }
    requestedHere.save(mine);
    reconvertHere.save(again);
    render();
    renderQueue();
    libraryChanged();
    status(
      (removed.length ? `Removed ${removed.length} from the queue. They're back in the list under Choose PDFs.` : "") +
        (failed.length
          ? ` ${failed.length} couldn't be removed from here (queued on the PC itself): delete their files in the library's requests folder there.`
          : ""),
      failed.length ? "error" : "info",
    );
  } catch (e) {
    status((e as Error).message, "error");
  } finally {
    updateRemove();
  }
}

let nowBars: { bar: HTMLProgressElement; time: HTMLElement; base: number; avg: number | null; at: number }[] = [];

function renderQueue(): void {
  if (ui.queue.hidden) return; // nothing to draw while the list tab is showing
  const tidy = tidyPriority(prioritized, pc);
  if (Object.keys(tidy).length !== Object.keys(prioritized).length) store.set(PRIO_KEY, (prioritized = tidy));
  const v = applyPriority(buildQueue(pc, index, names, requestedHere.all(), Date.now(), removedHere, new Set(Object.keys(reconvertHere.all()))), prioritized);
  const online = !!pc && pcOnline(pc);
  ui.qBatch.hidden = !v.batch;
  if (v.batch) {
    ui.qBatchText.textContent = `${v.batch.done} of ${v.batch.total} done`;
    ui.qEta.textContent = v.batch.left_s != null ? `${duration(v.batch.left_s)} left` : "";
    ui.qBatchBar.value = v.batch.total ? v.batch.done / v.batch.total : 0;
  }
  nowBars = [];
  const t = performance.now();
  ui.qNow.replaceChildren(
    ...v.now.map((it, i) => {
      const row = queueRow(it);
      if (i === 0) {
        const bar = document.createElement("progress");
        bar.max = 1;
        bar.setAttribute("aria-label", `Converting ${it.title}`);
        const time = document.createElement("small");
        time.className = "cv-now-time";
        row.append(bar, time);
        if (it.page && it.page.pages > 1) row.append(Object.assign(document.createElement("small"), { className: "cv-now-page", textContent: ` · page ${it.page.page} of ${it.page.pages}` }));
        if (it.engine === "flat")
          row.firstElementChild?.append(Object.assign(document.createElement("span"), { className: "rv-badge eng-flat", textContent: "Flat", title: "Being read by Flat's online OMR (1 credit a page)" }));
        nowBars.push({ bar, time, base: it.elapsed_s, avg: it.left_s != null ? it.elapsed_s + it.left_s : null, at: t });
      } else row.append(Object.assign(document.createElement("small"), { textContent: "next, same folder" }));
      return row;
    }),
  );
  if (!v.now.length) ui.qNow.append(li(online ? "Nothing right now." : "Nothing: your PC is off or not watching."));
  renderFlatFlag();
  tick();
  renderLive(pc, v.now[0] ?? null);
  ui.qNext.replaceChildren(...v.next.map((it, i) => pickRow(it, `${i + 1}. `, i > 0)));
  if (!v.next.length) ui.qNext.append(Object.assign(li("Nothing else in this batch."), { className: "hint" }));
  ui.qPickupBox.hidden = !v.pickup.length;
  ui.qPickup.replaceChildren(...v.pickup.map((it) => pickRow(it)));
  // the one converting now can't be stopped half way, so only what's waiting has a checkbox
  removable = [...v.next, ...v.pickup].map((it) => it.name);
  const keep = new Set(removable);
  for (const n of [...qSelected]) if (!keep.has(n)) qSelected.delete(n);
  updateRemove();
  ui.qRecent.replaceChildren(
    ...v.recent.map((r) => {
      const row = queueRow(r, `${ago(r.at)}${r.seconds ? `, took ${duration(r.seconds).replace("about ", "")}` : ""}`);
      const mark = document.createElement("span");
      mark.className = r.ok ? "cv-ok" : "cv-bad";
      mark.textContent = r.ok ? " ✓" : " failed";
      row.firstElementChild?.append(mark);
      if (!r.ok && isOutOfCredits(r.error)) row.firstElementChild?.append(flatBadge(r.error ?? ""));
      if (!r.ok && r.error) row.append(Object.assign(document.createElement("small"), { className: "cv-reason", textContent: r.error }));
      return row;
    }),
  );
  if (!v.recent.length) ui.qRecent.append(li("Nothing yet."));
}

/** Moves the progress bar of the PDF converting now along; touches only that bar and one line of text. */
function tick(): void {
  for (const b of nowBars) {
    const e = b.base + (performance.now() - b.at) / 1000;
    if (b.avg) {
      b.bar.value = Math.min(0.95, e / b.avg);
      b.time.textContent = e < b.avg ? `${duration(e).replace("about ", "")} in, ${duration(b.avg - e)} left` : `${duration(e).replace("about ", "")} in, taking longer than usual`;
    } else {
      b.bar.removeAttribute("value"); // no timings yet: an animated bar
      b.time.textContent = `${duration(e).replace("about ", "")} in`;
    }
  }
}

let poll = 0;
let ticker = 0;
function queueVisible(): boolean {
  return !ui.queue.hidden && !$("imp-convert").hidden && !$("view-convert").hidden && document.visibilityState === "visible";
}
/** While the Queue tab is on screen: check the PC every 15 s and move the bar every second. Otherwise nothing runs. */
function updateTimers(): void {
  const on = queueVisible();
  if (on && !poll) {
    poll = window.setInterval(() => void loadPc(), 15_000);
    ticker = window.setInterval(() => (queueVisible() ? tick() : updateTimers()), 1000);
  } else if (!on && poll) {
    clearInterval(poll);
    clearInterval(ticker);
    poll = ticker = 0;
  }
}

function showTab(tab: "pick" | "queue" | "review"): void {
  const queue = tab === "queue";
  ui.pick.hidden = tab !== "pick";
  ui.queue.hidden = !queue;
  ui.reviews.hidden = tab !== "review";
  ui.search.hidden = queue;
  ui.tabPick.setAttribute("aria-selected", String(tab === "pick"));
  ui.tabQueue.setAttribute("aria-selected", String(queue));
  ui.tabReview.setAttribute("aria-selected", String(tab === "review"));
  ui.search.placeholder = tab === "review" ? "Search conversions" : "Search PDFs without MusicXML";
  if (tab === "review") renderReviews();
  if (queue) {
    renderQueue();
    void loadPc();
  }
  updateTimers();
}
ui.qAll.addEventListener("click", () => {
  for (const n of removable) qSelected.add(n);
  renderQueue();
});
ui.qNone.addEventListener("click", () => {
  qSelected.clear();
  renderQueue();
});
ui.qRemove.addEventListener("click", () => void removeSelected());
ui.tabPick.addEventListener("click", () => showTab("pick"));
ui.tabQueue.addEventListener("click", () => showTab("queue"));
ui.tabReview.addEventListener("click", () => showTab("review"));
ui.rvFilter.addEventListener("change", renderReviews);
ui.rvAll.addEventListener("click", selectAllReviews);
ui.rvRejected.addEventListener("click", selectRejected);
ui.rvNone.addEventListener("click", () => {
  rvSelected.clear();
  redoArmed = false;
  renderReviews();
});
ui.rvApprove.addEventListener("click", () => void batchVerdict("approved"));
ui.rvReject.addEventListener("click", () => void batchVerdict("rejected"));
ui.rvRedo.addEventListener("click", () => void batchReconvert());
ui.splitFile.addEventListener("change", async () => {
  const f = ui.splitFile.files?.[0];
  ui.splitFile.value = ""; // the same file can be picked again
  if (!f) return;
  try {
    const { splitLocalFile } = await import("../split/ui");
    await splitLocalFile(f);
  } catch (err) {
    status(`Couldn't open the splitter: ${(err as Error).message}`, "error");
  }
});
document.addEventListener("visibilitychange", () => {
  updateTimers();
  if (queueVisible()) void loadPc();
});

ui.refresh.addEventListener("click", () => void load(true));
ui.go.addEventListener("click", () => void queue());
ui.retry.addEventListener("click", () => void queue(retrySel));
ui.failedAll.addEventListener("click", () => {
  for (const it of allFailed) retrySel.set(requestName(it.file), it);
  render();
});
ui.all.addEventListener("click", () => {
  for (const it of allVisible) selected.set(requestName(it.file), it);
  render();
});
ui.none.addEventListener("click", () => {
  selected.clear();
  render();
});
let typing = 0;
ui.search.addEventListener("input", () => {
  clearTimeout(typing);
  typing = window.setTimeout(render, 120);
});
onLibraryChanged(() => {
  if ($("view-convert").hidden) stale = true;
});

let stale = true;
const indexListeners = new Set<() => void>();

/** The library index the Import screen works from (null before it is loaded). */
export const currentIndex = (): LibraryIndex | null => index;
/** Called after the index is loaded or reloaded. */
export function onIndex(fn: () => void): void {
  indexListeners.add(fn);
}
/** Loads the index from Drive again (Refresh, or after the PC filed or locked something). */
export const reloadIndex = (): Promise<void> => load(true);
/** Approvals changed in PDF review: redraw the To convert list. */
export function approvalsChanged(): void {
  render();
}

/** Called when the Import screen opens: show the saved index straight away (works offline). */
export function enterConvert(): void {
  updateTimers();
  if (queueVisible() && !stale) void loadPc();
  window.setTimeout(() => void syncSplit(false), 300); // picks up flags made on another device, if signed in
  if (!stale) return;
  stale = false;
  void load(false);
}

/** The Convert tab came on screen or went off it. */
export function convertShown(): void {
  updateTimers();
  if (queueVisible()) void loadPc();
}
document.addEventListener("lento:live-now", () => renderQueue());
