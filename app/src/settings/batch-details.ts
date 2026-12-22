/**
 * Settings › Batch import data: asks the PC to look up many pieces online at once (the same lookup as Library › piece ›
 * Edit › Import data), shows how far it has got, and lists what it found. Nothing changes in the library until a piece
 * is opened here and taken with Use / Use all and Save (the Edit panel itself, loaded only when a piece is opened).
 *
 * Reads requests/_details_batch.json (a few numbers) every 10 s while a batch runs and Settings is on screen, and
 * details-batch.json (what was found) only when Review results is pressed.
 */
import { $, store } from "../core/app";
import { library } from "../core/library/connection";
import { BATCH_FILE, BATCH_PROGRESS, batchRequestFile, newBatchRequest, parseBatch, parseProgress, progressLine, toReview, type BatchProgress, type BatchStep, type ReviewItem, type Which } from "../core/library/batch-details";
import type { Piece } from "../core/library/model";

const POLL_MS = 10_000;
const SHOWN_AT_ONCE = 50; // rows drawn at a time, so a batch of thousands stays quick to open
const DONE_KEY = "batchDetailsDone"; // pieces taken or skipped on this device, for the batch that found them

const ui = {
  which: $<HTMLSelectElement>("set-bd-which"),
  start: $<HTMLButtonElement>("set-bd-start"),
  stop: $<HTMLButtonElement>("set-bd-stop"),
  resume: $<HTMLButtonElement>("set-bd-resume"),
  review: $<HTMLButtonElement>("set-bd-review"),
  bar: $<HTMLProgressElement>("set-bd-bar"),
  status: $("set-bd-status"),
  list: $("set-bd-list"),
};

let last: BatchProgress | null = null;
let timer = 0;
/** When a new batch was asked for, until the PC's progress shows it (an older batch's numbers are not shown). */
let pending = 0;
const SKEW_MS = 120_000; // the phone's and the PC's clocks may differ a little

function say(text: string, kind: "info" | "error" = "info"): void {
  ui.status.textContent = text;
  ui.status.dataset.kind = kind;
}

function show(p: BatchProgress | null): void {
  last = p;
  const { text, share } = progressLine(p);
  if (text) say(text, p?.message && p.state === "running" ? "error" : "info");
  ui.bar.hidden = share === null;
  if (share !== null) ui.bar.value = share;
  ui.stop.hidden = p?.state !== "running";
  ui.resume.hidden = p?.state !== "stopped";
  ui.start.textContent = p && p.state !== "none" ? "Start a new batch" : "Batch import data";
  ui.review.hidden = !p || !p.found;
  if (p && p.state !== "none") ui.review.textContent = `Review results (${p.new.toLocaleString()} with something new)`;
}

async function load(): Promise<void> {
  const lib = library();
  if (!lib) return;
  try {
    const p = parseProgress(await lib.readRequestsJson(BATCH_PROGRESS));
    if (pending && !(p?.asked && Date.parse(p.asked) >= pending - SKEW_MS)) return; // the PC hasn't started it yet
    pending = 0;
    show(p);
  } catch {
    /* offline for a moment: keep what's shown */
  }
}

/** While a batch runs and Settings is on screen, read its progress again every 10 s. */
function poll(): void {
  if (timer) return;
  timer = window.setInterval(() => {
    if ($("view-settings").hidden || (!pending && last && last.state !== "running")) {
      clearInterval(timer);
      timer = 0;
      return;
    }
    if (!document.hidden) void load();
  }, POLL_MS);
}

async function send(step: BatchStep): Promise<void> {
  const lib = library();
  if (!lib) return say("Connect your Google Drive library above first.", "error");
  for (const b of [ui.start, ui.stop, ui.resume]) b.disabled = true;
  try {
    const req = newBatchRequest(step, ui.which.value as Which);
    await lib.sendRequest(batchRequestFile(req.id), req);
    if (step === "start") {
      store.set(DONE_KEY, null);
      pending = Date.now();
      ui.list.hidden = true;
      ui.list.replaceChildren();
      show({ state: "running", total: 0, done: 0, left: 0, found: 0, new: 0 });
      say(`Asked your PC to look up ${req.which === "all" ? "every piece" : "the pieces missing details"}. It starts within a minute or so while it's on, and goes one piece every few seconds (IMSLP is a volunteer site). Nothing changes in your library until you take what it found.`);
    } else if (step === "stop") {
      ui.stop.hidden = true;
      say("Asked your PC to stop. What it found so far stays here to review.");
    } else {
      ui.resume.hidden = true;
      ui.stop.hidden = false;
      say("Asked your PC to carry on.");
      last = { ...(last ?? { total: 0, done: 0, left: 0, found: 0, new: 0 }), state: "running" };
    }
    poll();
  } catch {
    say("Couldn't reach Google Drive. Nothing changed; try again.", "error");
  } finally {
    for (const b of [ui.start, ui.stop, ui.resume]) b.disabled = false;
  }
}

/** Pieces already taken or skipped from this batch, on this device. */
function doneIds(asked: string | undefined): Set<string> {
  const d = store.get<{ asked?: string; ids?: string[] }>(DONE_KEY);
  return new Set(d && d.asked === asked ? (d.ids ?? []) : []);
}

function markDone(asked: string | undefined, id: string): void {
  const ids = doneIds(asked);
  ids.add(id);
  store.set(DONE_KEY, { asked, ids: [...ids] });
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function button(text: string, fn: () => void, cls = ""): HTMLButtonElement {
  const b = el("button", text, cls);
  b.type = "button";
  b.addEventListener("click", fn);
  return b;
}

async function review(): Promise<void> {
  const lib = library();
  if (!lib) return say("Connect your Google Drive library above first.", "error");
  if (!ui.list.hidden) {
    ui.list.hidden = true;
    return;
  }
  ui.review.disabled = true;
  try {
    const [batch, index] = await Promise.all([lib.readRootJson(BATCH_FILE).then(parseBatch), lib.cachedIndex().then((i) => i ?? lib.loadIndex())]);
    const pieces = index.pieces;
    const items = toReview(pieces, batch, doneIds(batch.asked));
    drawList(items, pieces, batch.asked);
  } catch (e) {
    say(`Couldn't read what your PC found: ${(e as Error).message}`, "error");
  } finally {
    ui.review.disabled = false;
  }
}

function drawList(items: ReviewItem[], pieces: Piece[], asked: string | undefined): void {
  ui.list.replaceChildren();
  ui.list.hidden = false;
  const head = el("p", "", "hint");
  const left = () => ui.list.querySelectorAll(".bd-row").length;
  const count = () => {
    const n = left();
    head.textContent = n
      ? `${items.length.toLocaleString()} piece${items.length === 1 ? "" : "s"} with something new. Open one to see what was found beside each box: tap Use (or Use all), then Save. Skip leaves it as it is.`
      : "Nothing left to review from this batch.";
  };
  ui.list.append(head);
  const ul = el("ul", "", "bd-items");
  ui.list.append(ul);
  let shown = 0;
  const more = button("", () => drawMore());
  const drawMore = () => {
    for (const it of items.slice(shown, shown + SHOWN_AT_ONCE)) ul.append(row(it, pieces, asked, count));
    shown = Math.min(items.length, shown + SHOWN_AT_ONCE);
    more.hidden = shown >= items.length;
    more.textContent = `Show ${Math.min(SHOWN_AT_ONCE, items.length - shown)} more`;
  };
  ui.list.append(more);
  drawMore();
  count();
}

function row(it: ReviewItem, pieces: Piece[], asked: string | undefined, count: () => void): HTMLLIElement {
  const li = el("li", "", "bd-row");
  li.dataset.piece = it.piece.id;
  const top = el("div", "", "bd-top");
  const what = el("div", "", "bd-what");
  what.append(el("strong", it.piece.title), el("span", it.piece.composer ? ` · ${it.piece.composer}` : ""));
  const where = `${it.check.source ?? "Online"}${it.check.page ? `: ${it.check.page}` : ""}`;
  what.append(el("small", `${it.changed} new or different · ${where}${it.check.sure ? "" : " (likely match, check it)"}`));
  const take = () => {
    markDone(asked, it.piece.id);
    li.remove();
    count();
  };
  let panel: HTMLElement | null = null;
  const open = button("Open", () => void toggle(), "primary");
  open.setAttribute("aria-expanded", "false");
  const skip = button("Skip", take);
  async function toggle(): Promise<void> {
    if (panel) {
      panel.hidden = !panel.hidden; // folded, not thrown away: what was typed stays
      open.textContent = panel.hidden ? "Open" : "Close";
      open.setAttribute("aria-expanded", String(!panel.hidden));
      return;
    }
    open.disabled = true;
    try {
      const { editPanel } = await import("../library/edit");
      // refresh is called once the PC has saved (or after a delete): this piece is taken
      panel = editPanel(it.piece, { refresh: take, pieces: () => pieces }, it.check);
      li.append(panel);
      open.textContent = "Close";
      open.setAttribute("aria-expanded", "true");
    } catch (e) {
      say(`Couldn't open it: ${(e as Error).message}`, "error");
    } finally {
      open.disabled = false;
    }
  }
  const tools = el("div", "", "bd-tools");
  tools.append(skip, open);
  top.append(what, tools);
  li.append(top);
  return li;
}

ui.start.addEventListener("click", () => {
  if (last && last.state !== "none" && last.done > 0 && ui.start.dataset.armed !== "1") {
    ui.start.dataset.armed = "1";
    ui.start.textContent = "Yes, start over";
    return say(`Starting a new batch drops what the last one found (${last.found.toLocaleString()} pieces). Tap again to start over.`);
  }
  delete ui.start.dataset.armed;
  void send("start");
});
ui.stop.addEventListener("click", () => void send("stop"));
ui.resume.addEventListener("click", () => void send("resume"));
ui.review.addEventListener("click", () => void review());

/** Settings opened: show the last batch, and follow it while it runs. */
export function showBatchDetails(): void {
  void load().then(() => {
    if (last?.state === "running") poll();
  });
}
