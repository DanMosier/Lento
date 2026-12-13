/**
 * The Import screen (it was Convert PDF): three tabs, one per step a PDF takes on its way to MusicXML.
 *
 *   1 Import new PDFs  new downloads and split pieces, named by your PC (organize-ui.ts), then a list of what your
 *                      PC is still checking (scan grade, cleaned copy, split check)
 *   2 PDF review       details against IMSLP, original vs cleaned, the splitter, Approve (details-ui.ts)
 *   3 Convert          approved PDFs, the queue and the MusicXML review (convert/ui.ts)
 *
 * Each tab draws only while it is on screen, and only the Convert tab checks on the PC on a timer.
 */
import { $, store } from "../core/app";
import type { Piece } from "../core/library/model";
import { approvalsChanged, convertShown, currentIndex, enterConvert, onIndex, openSplit, reloadIndex } from "../convert/ui";
import { approvedHere, withoutDeleted } from "./approved";
import { closeDetails, detailsChanged, initDetails, openDetails } from "./details-ui";
import { closeOrganize, initOrganize, openOrganize } from "./organize-ui";
import { bindOrder, order, pieceKeys } from "./order";
import { checkSteps, checksDone, sortStages } from "./stage";

type Stage = "new" | "review" | "convert";
const STAGE_KEY = "import.stage";
const PAGE = 40;

const ui = {
  tabs: { new: $<HTMLButtonElement>("imp-tab-new"), review: $<HTMLButtonElement>("imp-tab-review"), convert: $<HTMLButtonElement>("imp-tab-convert") },
  panels: { new: $("imp-new"), review: $("imp-review"), convert: $("imp-convert") },
  checkHint: $("imp-checking-hint"),
  checkList: $<HTMLUListElement>("imp-checking-list"),
  checkMore: $<HTMLButtonElement>("imp-checking-more"),
  checkSkip: $<HTMLButtonElement>("imp-checking-skip"),
  checkSort: $<HTMLSelectElement>("imp-checking-sort"),
  checkCheck: $<HTMLSelectElement>("imp-checking-check"),
};

let stage: Stage = (store.get<Stage>(STAGE_KEY) as Stage) ?? "new";
if (!(stage in ui.tabs)) stage = "new";
let skipChecks = false; // "Review them now anyway" (this visit only)
let limit = PAGE;
const checkOrder = bindOrder("checking", ui.checkSort, ui.checkCheck, "new", () => {
  limit = PAGE;
  drawChecking();
});

const pieces = (): Piece[] => withoutDeleted(currentIndex()?.pieces ?? []); // minus PDFs just deleted in PDF review

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (text) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

/** The tab labels' counts: cheap (one pass over the index), so redrawn whenever anything changes. */
function counts(): void {
  const l = sortStages(pieces(), approvedHere.all(), skipChecks, false);
  const label = (n: number) => (n ? ` ${n.toLocaleString()}` : "");
  ui.tabs.new.querySelector(".imp-count")!.textContent = label(l.checking.length);
  ui.tabs.review.querySelector(".imp-count")!.textContent = label(l.review.length);
}

/** Checking on your PC: imported PDFs the PC hasn't finished checking. */
function drawChecking(): void {
  if (stage !== "new") return;
  const all = sortStages(pieces(), approvedHere.all(), false, false).checking;
  const list = order(all, checkOrder.sort, checkOrder.check, pieceKeys);
  const n = list.length;
  ui.checkHint.textContent = all.length && !n
    ? "None of them match the filter."
    : n
    ? `Your PC checks these by itself while it's on and idle, newest first. They move to PDF review when it's done.`
    : "Nothing being checked. Imported PDFs show here until your PC has looked at them.";
  const frag = document.createDocumentFragment();
  for (const p of list.slice(0, limit)) {
    const li = el("li");
    li.append(el("span", p.title));
    for (const f of p.files) {
      if (f.kind !== "pdf" || f.musicxml || checksDone(f)) continue;
      const steps = el("small", undefined, "imp-steps");
      for (const s of checkSteps(f)) steps.append(el("span", `${s.done ? "✓" : "…"} ${s.label}`, s.done ? "imp-done" : "imp-wait"));
      li.append(el("small", [p.composer, f.edition || f.variant].filter(Boolean).join(" · ")), steps);
    }
    frag.append(li);
  }
  ui.checkList.replaceChildren(frag);
  ui.checkMore.hidden = n <= limit;
  ui.checkMore.textContent = `Show ${Math.min(PAGE, n - limit)} more`;
  ui.checkSkip.hidden = !all.length || skipChecks;
}

function show(next: Stage): void {
  stage = next;
  store.set(STAGE_KEY, stage);
  for (const k of Object.keys(ui.tabs) as Stage[]) {
    ui.tabs[k].setAttribute("aria-selected", String(k === stage));
    ui.panels[k].hidden = k !== stage;
  }
  if (stage === "new") openOrganize();
  else closeOrganize();
  if (stage === "review") openDetails();
  else closeDetails();
  convertShown();
  limit = PAGE;
  counts();
  drawChecking();
}

initOrganize({
  taken: () => new Set(pieces().flatMap((p) => p.files.flatMap((f) => [f.name, f.musicxml ?? ""]).filter(Boolean))),
  refresh: () => void reloadIndex(),
});
initDetails({
  pieces,
  refresh: () => reloadIndex(),
  split: (piece, file) => void openSplit(piece, file, { piece: piece.id, pdf: file.name, title: piece.title }),
  changed: () => {
    counts();
    approvalsChanged();
  },
  skipChecks: () => skipChecks,
});
onIndex(() => {
  counts();
  drawChecking();
  detailsChanged();
});
for (const k of Object.keys(ui.tabs) as Stage[]) ui.tabs[k].addEventListener("click", () => show(k));
ui.checkMore.addEventListener("click", () => {
  limit += PAGE;
  drawChecking();
});
ui.checkSkip.addEventListener("click", () => {
  skipChecks = true;
  show("review");
});

let first = true;
/** The Import screen opened. */
export function enterImport(): void {
  enterConvert();
  if (first) {
    first = false;
    show(stage);
  } else if (stage === "new") openOrganize();
  else if (stage === "review") openDetails();
  else convertShown();
}

/** Leaving the screen: stop the tabs' look-ups. */
export function leaveImport(): void {
  closeOrganize();
  closeDetails();
}
