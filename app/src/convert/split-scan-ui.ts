/**
 * The "Find PDFs to split" part of the To split screen: asks the PC to scan the library (split-scan.ts), shows how far
 * it has got, and lists the PDFs it suggests, a page at a time so a long list never slows the screen. Each can be
 * split at once (with the PC's suggested cuts already in place), added to the To split list, or dismissed.
 */
import type { Piece, LibraryFile, LibraryIndex } from "../core/library/model";
import { library } from "../core/library/connection";
import { timed } from "../core/perf";
import type { Cut } from "../split/plan";
import { setSplit } from "./split-list";
import { changeSplit, currentSplit } from "./split-store";
import { KIND_LABEL, SCAN_FILE, countByKind, describe, openSuggestions, parseScan, progressText, scanRequest, type ScanItem, type ScanKind, type ScanResults } from "./split-scan";

export interface ScanHost {
  index: () => LibraryIndex | null;
  split: (piece: Piece, file: LibraryFile, e: { piece: string; pdf: string; title: string }, cuts: Cut[]) => void;
  pdf: (piece: Piece, file: LibraryFile) => void;
}

const PAGE = 40; // rows drawn at a time
const POLL = 30_000; // while the dialog is open and the PC is scanning

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let host: ScanHost;
let ui: {
  go: HTMLButtonElement;
  refresh: HTMLButtonElement;
  status: HTMLElement;
  tabs: HTMLElement;
  list: HTMLUListElement;
  more: HTMLButtonElement;
  dialog: HTMLDialogElement;
};
let scan: ScanResults | null = null;
let loaded = false;
let failed = false;
let asked = false; // a start was sent and the PC hasn't answered yet
let show: ScanKind | "all" = "all";
let shown = PAGE;
let timer = 0;
let loading: Promise<void> | null = null;
let byId: { index: LibraryIndex | null; map: Map<string, Piece> } = { index: null, map: new Map() };

function pieceOf(id: string): Piece | undefined {
  const index = host.index();
  if (byId.index !== index) byId = { index, map: new Map((index?.pieces ?? []).map((p) => [p.id, p])) };
  return byId.map.get(id);
}

export function initScan(h: ScanHost): void {
  host = h;
  ui = {
    go: $<HTMLButtonElement>("cv-scan-go"),
    refresh: $<HTMLButtonElement>("cv-scan-refresh"),
    status: $("cv-scan-status"),
    tabs: $("cv-scan-tabs"),
    list: $<HTMLUListElement>("cv-scan-list"),
    more: $<HTMLButtonElement>("cv-scan-more"),
    dialog: $<HTMLDialogElement>("cv-split"),
  };
  ui.go.addEventListener("click", () => void ask(scan?.state === "scanning" || asked ? "stop" : "start"));
  ui.refresh.addEventListener("click", () => void load());
  ui.more.addEventListener("click", () => {
    shown += PAGE;
    renderScan();
  });
  for (const b of ui.tabs.querySelectorAll<HTMLButtonElement>("[data-kind]")) {
    b.addEventListener("click", () => {
      show = b.dataset.kind as ScanKind | "all";
      shown = PAGE;
      renderScan();
    });
  }
  ui.dialog.addEventListener("close", () => clearTimeout(timer));
}

/** Called when the To split screen opens: draws what's known now and fetches the PC's latest. */
export function openScan(): void {
  renderScan();
  void load();
}

function load(): Promise<void> {
  loading ??= (async () => {
    const lib = library();
    try {
      if (!lib) throw new Error("no library");
      if (!loaded) {
        // this device's copy first, so the list shows at once (and offline)
        scan = parseScan(await lib.cachedRequestsJson(SCAN_FILE).catch(() => null));
        if (scan) {
          loaded = true;
          renderScan();
        }
      }
      scan = parseScan(await lib.readRequestsJson(SCAN_FILE, true));
      failed = false;
      if (scan?.state === "scanning" || (scan && scan.state !== "idle" && asked && Date.parse(scan.at) > askedAt)) asked = false;
    } catch {
      failed = true;
    } finally {
      loaded = true;
      loading = null;
    }
    renderScan();
    clearTimeout(timer);
    if (ui.dialog.open && (scan?.state === "scanning" || asked)) timer = window.setTimeout(() => void load(), POLL);
  })();
  return loading;
}

let askedAt = 0;

async function ask(step: "start" | "stop"): Promise<void> {
  const lib = library();
  if (!lib) {
    ui.status.textContent = "Connect your Google Drive library in Settings first.";
    return;
  }
  ui.go.disabled = true;
  try {
    await lib.sendRequest(scanRequest(`${Date.now()}`), { step, at: new Date().toISOString() });
    asked = step === "start";
    askedAt = Date.now();
    if (scan) scan = { ...scan, state: step === "stop" ? "stopped" : scan.state };
    clearTimeout(timer);
    if (asked) timer = window.setTimeout(() => void load(), POLL);
  } catch {
    ui.status.textContent = "Couldn't reach Google Drive to ask your PC (offline?).";
    ui.go.disabled = false;
    return;
  }
  ui.go.disabled = false;
  renderScan();
}

/** Draws the scan part of the To split screen (only while it's open). */
export function renderScan(): void {
  if (!ui?.dialog.open) return;
  void timed("split-scan-render", () => {
    const open = openSuggestions(scan, currentSplit());
    const scanning = scan?.state === "scanning" || asked;
    ui.go.textContent = scanning ? "Stop scanning" : scan ? "Check new PDFs" : "Find PDFs to split";
    ui.go.classList.toggle("primary", !scanning);
    ui.go.setAttribute("aria-pressed", String(scanning));
    let text = progressText(scan, asked, open.length);
    if (asked && scan && scan.state !== "scanning") text = `Asked your PC to start. ${text}`;
    if (failed) text = loaded && scan ? `${text} (Couldn't refresh: offline?)` : "Couldn't read the scan from Google Drive (offline?).";
    else if (!loaded) text = "Looking for your PC's scan…";
    ui.status.textContent = text;

    const counts = countByKind(open);
    ui.tabs.hidden = !open.length;
    for (const b of ui.tabs.querySelectorAll<HTMLButtonElement>("[data-kind]")) {
      const k = b.dataset.kind as ScanKind | "all";
      b.setAttribute("aria-selected", String(k === show));
      b.querySelector(".lib-count")!.textContent = `(${counts[k]})`;
    }
    const list = show === "all" ? open : open.filter((i) => i.kind === show);
    ui.list.replaceChildren(...list.slice(0, shown).map(row));
    ui.more.hidden = list.length <= shown;
    ui.more.textContent = `Show more (${list.length - shown} left)`;
  });
}

function row(i: ScanItem): HTMLLIElement {
  const piece = pieceOf(i.piece);
  const file = piece?.files.find((f) => f.name === i.pdf);
  const title = piece?.title || i.piece;
  const li = document.createElement("li");
  const name = Object.assign(document.createElement("span"), { textContent: title });
  name.append(Object.assign(document.createElement("span"), { className: "cv-scan-kind", textContent: KIND_LABEL[i.kind] }));
  const sub = Object.assign(document.createElement("small"), { textContent: `${i.pdf} · ${describe(i)}` });
  const why = i.cuts.find((c) => c.why)?.why;
  if (why) sub.title = `Signs: ${why}`;
  const acts = Object.assign(document.createElement("span"), { className: "cv-split-acts" });
  const btn = (text: string, aria: string, fn: () => void) => {
    const b = Object.assign(document.createElement("button"), { type: "button", textContent: text });
    b.setAttribute("aria-label", `${aria} ${title}`);
    b.addEventListener("click", fn);
    acts.append(b);
  };
  const entry = { piece: i.piece, pdf: i.pdf, title };
  if (piece && file) {
    btn("Split", "Split", () => host.split(piece, file, entry, i.cuts));
    btn("PDF", "Open the PDF of", () => host.pdf(piece, file));
  }
  btn("Add", "Add to the To split list:", () => changeSplit((l) => setSplit(l, i.piece, i.pdf, title, "flagged")));
  btn("Skip", "Not one to split:", () => changeSplit((l) => setSplit(l, i.piece, i.pdf, title, "off")));
  li.append(name, sub, acts);
  return li;
}
