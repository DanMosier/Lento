/**
 * Import › PDF review (formerly the Library's "Details" window). Each piece whose PDF the PC has finished checking
 * waits here: its details beside what your PC found on IMSLP (or MusicBrainz), its scan grade, the original PDF and
 * the cleaned copy, and a way into the splitter. Approve it and two things happen: the piece's details are locked
 * (the PC's online check never touches them again until you unlock them), and the PDF is marked approved
 * (<pdf>.import.json), so Convert offers it.
 *
 * The app can't change the PC's files, so locks go to the PC's watcher as requests in requests/, and it answers in
 * requests/_details.json. Approvals are small files the app writes beside the PDF itself.
 */
import { $, store } from "../core/app";
import { library } from "../core/library/connection";
import { openPieceFolder } from "../core/library/library";
import { pcOnline, type LibraryFile, type PcStatus, type Piece } from "../core/library/model";
import { scanBadge } from "../convert/scan-grade";
import { approvedHere, approvePdf, deletedHere, unapprovePdf, type Use } from "./approved";
import { cancelPreview, preview } from "./preview";
import {
  ANSWERS_FILE,
  changes,
  scoreFiles,
  CHECK_FILE,
  current,
  FIELDS,
  LABELS,
  newRequest,
  parseChecks,
  progress,
  requestFile,
  search,
  settle,
  suggested,
  tabOf,
  toWrite,
  type Answers,
  type Check,
  type CheckFile,
  type Details,
  type Sent,
  type Step,
} from "../core/library/details";
import { bindOrder, order, pieceKeys } from "./order";
import { clearCrop, cropOf, openCrop } from "./crop";
import { cleanedPath, isApproved, sortStages, sourceLabel, toApprove, type StageLists } from "./stage";

interface Host {
  /** The library's pieces (library.json as this device last loaded it). */
  pieces(): Piece[];
  /** The PC changed library.json (after a lock): load it again. */
  refresh(): Promise<void> | void;
  /** Opens the splitter on one of a piece's PDFs. */
  split(piece: Piece, file: LibraryFile): void;
  /** Approvals changed here: redraw the other tabs' counts. */
  changed(): void;
  /** PDFs the PC hasn't finished checking are shown here too (you asked to review them anyway). */
  skipChecks(): boolean;
}

type Show = "review" | "approved" | "all";

const ui = {
  panel: $("lib-det"),
  progress: $("lib-det-progress"),
  tabs: $("lib-det").querySelectorAll<HTMLButtonElement>(".org-tabs [data-show]"),
  search: $<HTMLInputElement>("lib-det-search"),
  hint: $("lib-det-hint"),
  list: $<HTMLUListElement>("lib-det-list"),
  status: $("lib-det-status"),
  confirm: $("lib-det-confirm"),
  confirmText: $("lib-det-confirm-text"),
  no: $<HTMLButtonElement>("lib-det-no"),
  yes: $<HTMLButtonElement>("lib-det-yes"),
  actions: $("lib-det-actions"),
  tickSure: $<HTMLButtonElement>("lib-det-tick-sure"),
  lock: $<HTMLButtonElement>("lib-det-lock"),
  undo: $<HTMLButtonElement>("lib-det-undo"),
  sort: $<HTMLSelectElement>("lib-det-sort"),
  check: $<HTMLSelectElement>("lib-det-check"),
};

const PAGE = 60; // rows drawn at a time; "Show more" adds the next
const POLL_MS = 10_000;
const SENT_KEY = "library.detailsSent";
const USE_KEY = "import.use"; // the copy chosen per piece, until it's approved

let host: Host | null = null;
let checks: CheckFile | null = null;
let checksAt = 0; // when details-check.json was last fetched
let pc: PcStatus | null = null;
let sent: Record<string, Sent> = store.get<Record<string, Sent>>(SENT_KEY) ?? {};
let lists: StageLists = { checking: [], review: [], approved: [], all: [] };
let show: Show = "review";
let query = "";
let limit = PAGE;
let open: string | null = null; // the piece whose editor is open
const drafts = new Map<string, Details>(); // editor values not sent yet, by piece
let uses: Record<string, Use> = store.get<Record<string, Use>>(USE_KEY) ?? {};
let ticked = new Set<string>();
let onYes: (() => void) | null = null;
let poll = 0;
let loading = false;
let busy = false;
let active = false;
const sorting = bindOrder("review", ui.sort, ui.check, "new", () => {
  limit = PAGE;
  draw();
});
/** The rows a tab shows: searched, filtered and sorted as chosen. */
const shownIn = (s: Show): Piece[] => order(search(lists[s], checks ?? { pieces: {} }, query), sorting.sort, sorting.check, pieceKeys);
let lastDeleted: { piece: string; pdf: string; title: string } | null = null; // for Undo, until the next delete

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (text) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function status(text: string, kind: "info" | "error" = "info"): void {
  ui.status.textContent = text;
  ui.status.dataset.kind = kind;
}

function saveSent(next: Record<string, Sent>): void {
  sent = next;
  store.set(SENT_KEY, sent);
}

export function initDetails(h: Host): void {
  host = h;
}

/** The PDF review tab came on screen. */
export function openDetails(): void {
  active = true;
  limit = PAGE;
  sortAll();
  draw();
  // the PC's findings change slowly: fetched at most every few minutes while you go back and forth
  if (!checks || Date.now() - checksAt > 180_000) void load();
  else schedule();
}

/** The tab went off screen. */
export function closeDetails(): void {
  if (!active) return;
  active = false;
  clearTimeout(poll);
  cancelPreview();
  endAsk();
}

/** The index changed (Refresh, a filing): sort again if on screen. */
export function detailsChanged(): void {
  if (!active) return;
  sortAll();
  draw();
}

/** How many pieces wait in PDF review, for the tab's label. */
export function reviewCount(pieces: Piece[], skip: boolean): number {
  return sortStages(pieces, approvedHere.all(), skip, false).review.length;
}

/** Fetches the PC's check (downloaded only when it changed), its answers and whether it is on. */
async function load(): Promise<void> {
  const lib = library();
  if (!lib) {
    ui.hint.textContent = "Connect your library first (Library or Settings).";
    return;
  }
  if (loading) return;
  loading = true;
  if (!checks) status("Loading what your PC found…");
  try {
    const [file, answers, st] = await Promise.all([
      lib.readRootText(CHECK_FILE),
      lib.readRequestsJson(ANSWERS_FILE).catch(() => null),
      lib.pcStatus().catch(() => null),
    ]);
    checks = file ? parseChecks(file.text) : { pieces: {} };
    checksAt = Date.now();
    pc = st;
    takeAnswers(answers as Answers | null);
    if (!Object.keys(sent).length && ui.status.dataset.kind !== "error") status("");
  } catch (e) {
    status(`Couldn't load what your PC found: ${(e as Error).message}`, "error");
    checks ??= { pieces: {} };
  } finally {
    loading = false;
  }
  sortAll();
  draw();
  schedule();
}

/** Clears requests the PC has done; returns whether any were. */
function takeAnswers(answers: Answers | null): boolean {
  const { left, answered } = settle(sent, answers, host?.pieces() ?? []);
  const changed = Object.keys(left).length !== Object.keys(sent).length;
  saveSent(left);
  const bad = answered.filter((a) => !a.ok || a.problems?.length);
  if (bad.length) status(`Your PC: ${bad.map((a) => [a.message, ...(a.problems ?? []).slice(0, 2)].filter(Boolean).join(" · ")).join("; ")}`, "error");
  else if (answered.length) status(`Your PC: ${answered.map((a) => a.message).filter(Boolean).join("; ")}.`);
  return changed;
}

/** While a lock is on its way and the tab is open, look for the PC's answer every few seconds. */
function schedule(): void {
  clearTimeout(poll);
  if (!Object.keys(sent).length || !active) return;
  poll = window.setTimeout(async () => {
    const lib = library();
    if (!lib || !active) return;
    try {
      const answers = (await lib.readRequestsJson(ANSWERS_FILE)) as Answers | null;
      if (takeAnswers(answers)) {
        await host?.refresh(); // the locked details are in library.json now
        return void load();
      }
      drawWaiting();
    } catch {
      /* offline for a moment: try again */
    }
    schedule();
  }, POLL_MS);
}

function drawWaiting(): void {
  const n = Object.keys(sent).length;
  if (!n) return;
  const first = Math.min(...Object.values(sent).map((s) => s.sent));
  const min = Math.floor((Date.now() - first) / 60000);
  const off = pc && !pcOnline(pc) ? " It looks off: this goes through when it's back on." : "";
  status(`Saving the details of ${plural(n, "piece")}. Waiting for your PC${min >= 1 ? ` (${min} min so far)` : ""}…${off}`);
}

async function send(step: Step, pieces: Record<string, Details>): Promise<void> {
  const lib = library();
  if (!lib || !Object.keys(pieces).length) return;
  const req = newRequest(step, pieces);
  await lib.sendRequest(requestFile(req), req);
  const next = { ...sent };
  for (const [pid, d] of Object.entries(pieces)) {
    next[pid] = { id: req.id, step, sent: Date.now(), details: d };
    drafts.delete(pid);
  }
  saveSent(next);
}

/** Approves pieces: locks their details (with the ones given) and marks their PDFs approved. */
async function approve(pieces: { piece: Piece; details: Details }[]): Promise<void> {
  const lib = library();
  if (!lib || !pieces.length || busy) return;
  busy = true;
  drawFoot();
  let done = 0;
  try {
    const locks: Record<string, Details> = {};
    for (const { piece, details } of pieces) {
      status(`Approving ${done + 1} of ${pieces.length}…`);
      for (const f of toApprove(piece, approvedHere.all())) await approvePdf(lib, piece, f, f.cleaned ? (uses[piece.id] ?? "cleaned") : "");
      if (!piece.locked || Object.keys(details).length) locks[piece.id] = details;
      ticked.delete(piece.id);
      if (open === piece.id) open = null;
      done++;
    }
    if (Object.keys(locks).length) await send("lock", locks);
    status(`Approved ${plural(done, "piece")}. ${done === 1 ? "It's" : "They're"} in Convert now; your PC locks the details next.`);
  } catch (e) {
    status(`Approved ${done} of ${pieces.length}, then: ${(e as Error).message}`, "error");
  } finally {
    busy = false;
    host?.changed();
    sortAll();
    draw();
    schedule(); // the "waiting for your PC" line comes with the next look, so this message is seen first
  }
}

async function unapprove(piece: Piece): Promise<void> {
  const lib = library();
  if (!lib || busy) return;
  busy = true;
  try {
    for (const f of piece.files) if (f.kind === "pdf" && !f.musicxml && isApproved(f, approvedHere.all())) await unapprovePdf(lib, piece, f);
    status(`${piece.title} is back in To review.`);
  } catch (e) {
    status(`Couldn't take the approval back: ${(e as Error).message}`, "error");
  } finally {
    busy = false;
    open = null;
    host?.changed();
    sortAll();
    draw();
  }
}

// ---- drawing ----

function sortAll(): void {
  lists = sortStages(host?.pieces() ?? [], approvedHere.all(), host?.skipChecks() ?? false);
}

const checkOf = (p: Piece): Check | undefined => checks?.pieces[p.id];

function draw(): void {
  ui.progress.textContent = progress(checks) + (pc && !pcOnline(pc) ? " Your PC looks off right now." : "");
  for (const t of ui.tabs) {
    const s = t.dataset.show as Show;
    t.querySelector(".lib-count")!.textContent = s !== "all" && lists[s].length ? lists[s].length.toLocaleString() : "";
    t.setAttribute("aria-selected", String(s === show));
  }
  ui.hint.textContent =
    show === "review"
      ? lists.review.length
        ? "Your PC has checked these. Tap one to compare its details with what IMSLP says, look at the original and cleaned PDF, split it if it holds several pieces, then approve it. Approved PDFs move on to Convert, and their details are locked."
        : lists.checking.length
          ? "Nothing to review yet: your PC is still checking what you imported (see Import new PDFs)."
          : "Nothing to review. Import new PDFs to bring more in."
      : show === "approved"
        ? "Approved and waiting in Convert. Take one back to review it again."
        : "Every piece in the library. Change a piece's details and save them, or unlock one so your PC looks it up again.";
  const list = shownIn(show);
  const frag = document.createDocumentFragment();
  for (const p of list.slice(0, limit)) frag.append(rowEl(p));
  if (list.length > limit) {
    const more = el("button", `Show ${Math.min(PAGE, list.length - limit)} more (of ${(list.length - limit).toLocaleString()})`, "org-more");
    more.type = "button";
    more.addEventListener("click", () => {
      limit += PAGE;
      draw();
    });
    const li = el("li");
    li.append(more);
    frag.append(li);
  }
  if (!list.length) frag.append(el("li", query || (sorting.check !== "all" && lists[show].length) ? "Nothing matches." : "None here.", "org-empty"));
  ui.list.replaceChildren(frag);
  drawFoot();
}

/** What the details check says about a piece, as a short tag. */
function detailsTag(p: Piece): [string, string] | null {
  const t = tabOf(p, checkOf(p), sent[p.id]);
  if (t === "locked") return ["🔒 details locked", "det-locked"];
  if (t === "review") return [checkOf(p)?.sure ? `${checkOf(p)?.source}: new details` : `${checkOf(p)?.source}: maybe new details`, checkOf(p)?.sure ? "det-sure" : "det-maybe"];
  if (t === "same") return ["same as online", "det-same"];
  if (t === "none") return ["not found online", "det-none"];
  return null;
}

function badges(p: Piece): HTMLElement {
  const box = el("span", undefined, "imp-badges");
  const pdfs = p.files.filter((f) => f.kind === "pdf" && (show === "all" || (!f.musicxml && f.from !== "musescore")));
  const first = pdfs[0];
  const scan = scanBadge(first);
  if (scan) box.append(el("span", scan.label, `rv-badge scan-${scan.grade}`));
  if (first?.cleaned) box.append(el("span", "Cleaned copy", "rv-badge imp-cleaned"));
  const pieces = Math.max(0, ...pdfs.map((f) => f.split_pieces ?? 0));
  if (pieces >= 2) box.append(el("span", `${pieces} pieces?`, "rv-badge split"));
  if (pdfs.length > 1) box.append(el("span", `${pdfs.length} PDFs`, "rv-badge"));
  const d = detailsTag(p);
  if (d) box.append(el("span", d[0], `det-tag ${d[1]}`));
  return box;
}

function rowEl(p: Piece): HTMLLIElement {
  const c = checkOf(p);
  const li = el("li", undefined, "org-item det-item");
  li.dataset.id = p.id;
  const line = el("div", undefined, "org-line");
  const waiting = sent[p.id];
  if (show === "review") {
    const tick = el("label", undefined, "org-tick");
    const box = el("input");
    box.type = "checkbox";
    box.checked = ticked.has(p.id);
    box.setAttribute("aria-label", `Approve ${p.title}`);
    box.addEventListener("change", () => {
      if (box.checked) ticked.add(p.id);
      else ticked.delete(p.id);
      li.classList.toggle("ticked", box.checked);
      drawFoot();
    });
    tick.append(box);
    line.append(tick);
    if (box.checked) li.classList.add("ticked");
  }
  const head = el("button", undefined, "org-row");
  head.type = "button";
  head.setAttribute("aria-expanded", String(open === p.id));
  const diff = changes(p, c);
  const top = el("span", undefined, "org-new");
  top.append(el("strong", waiting?.details?.title ?? p.title));
  if (waiting) top.append(el("span", waiting.step === "unlock" ? "unlocking…" : "saving…", "org-tag"));
  head.append(top);
  const was = diff.some((d) => d.field === "title") && !p.locked ? `${p.composer} · found: ${c?.found?.title}` : p.composer;
  head.append(el("small", was, "org-from"));
  head.append(badges(p));
  head.addEventListener("click", () => {
    open = open === p.id ? null : p.id;
    draw();
  });
  line.append(head);
  li.append(line);
  if (open === p.id) {
    li.append(editor(p, c));
    requestAnimationFrame(() => li.scrollIntoView({ block: "nearest" }));
  }
  return li;
}

type Pane = "details" | "pdf" | "cleaned" | "musicxml";
let pane: Pane = "details"; // the editor tab last used, kept while moving between pieces
let edition = 0; // which of a piece's PDFs the PDF tabs show

/** The piece's details, with tabs to look at its PDF (original and cleaned) and MusicXML while deciding. */
function editor(p: Piece, c: Check | undefined): HTMLElement {
  const wrap = el("div", undefined, "org-edit-wrap det-edit-wrap");
  const files = scoreFiles(p);
  if (edition >= files.length) edition = 0;
  const tabs = el("div", undefined, "cv-tabs org-edit-tabs");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "Show");
  const view = el("div", undefined, "org-prev");
  const pick = el("select", undefined, "det-edition");
  pick.setAttribute("aria-label", "Which score");
  files.forEach((f, i) => pick.append(new Option(f.label, String(i), false, i === edition)));
  pick.hidden = files.length < 2;
  const note = el("p", undefined, "hint imp-prev-note");
  const frame = el("div");
  view.append(pick, note, frame);
  const box = details(p, c);
  const pdfOf = () => p.files.find((f) => f.name === files[edition]?.pdf);
  const path = (k: Exclude<Pane, "details">) => {
    const f = files[edition];
    if (k === "cleaned") return f?.pdf && pdfOf()?.cleaned ? cleanedPath(p.id, f.pdf) : "";
    const name = f?.[k];
    return name ? `pieces/${p.id}/${name}` : "";
  };
  const showPane = (next: Pane) => {
    pane = next;
    for (const b of tabs.children) {
      const k = (b as HTMLElement).dataset.pane as Pane;
      b.setAttribute("aria-selected", String(k === next));
      if (k !== "details") {
        (b as HTMLButtonElement).disabled = !path(k);
        (b as HTMLButtonElement).title = path(k) ? "" : k === "cleaned" ? "No cleaned copy: the scan didn't need one (or your PC hasn't made it yet)" : k === "pdf" ? "No PDF for this piece" : "No MusicXML for this piece";
      }
    }
    if (next !== "details" && !path(next)) pane = "details";
    box.hidden = pane !== "details";
    view.hidden = pane === "details";
    const f = pdfOf();
    note.textContent =
      pane === "cleaned" ? `Cleaned copy: ${f?.cleaned}.` : pane === "pdf" ? [scanBadge(f)?.note, f?.split_pieces ? `Looks like ${f.split_pieces} pieces in one PDF.` : ""].filter(Boolean).join(" ") : pane === "musicxml" ? sourceLabel(f ?? {} as LibraryFile) : "";
    note.hidden = !note.textContent;
    if (pane === "details") cancelPreview();
    else void preview(frame, path(pane as Exclude<Pane, "details">), pane === "musicxml" ? "musicxml" : "pdf", "This file isn't in Drive any more (moved or renamed since?). Press Refresh.");
  };
  for (const [k, label] of [["details", "Details"], ["pdf", "Original"], ["cleaned", "Cleaned"], ["musicxml", "MusicXML"]] as [Pane, string][]) {
    const b = el("button", label);
    b.type = "button";
    b.setAttribute("role", "tab");
    b.dataset.pane = k;
    b.addEventListener("click", () => showPane(k));
    tabs.append(b);
  }
  pick.addEventListener("change", () => {
    edition = Number(pick.value);
    showPane(pane);
  });
  wrap.append(tabs, box, view);
  requestAnimationFrame(() => showPane(pane));
  return wrap;
}

function details(p: Piece, c: Check | undefined): HTMLElement {
  const box = el("div", undefined, "org-edit det-edit");
  const now = current(p);
  const offer = show === "review" && !p.locked && !!c?.found; // what the PC found goes in the boxes, to take or change
  const start = offer ? suggested(p, c) : now;
  const values: Details = { ...start, ...(drafts.get(p.id) ?? {}) };
  for (const f of FIELDS) {
    const lab = el("label", undefined, "org-field");
    const input = el("input");
    input.value = values[f] ?? "";
    input.spellcheck = false;
    input.setAttribute("autocomplete", "off");
    input.addEventListener("input", () => {
      drafts.set(p.id, { ...(drafts.get(p.id) ?? {}), [f]: input.value });
    });
    lab.append(el("span", LABELS[f]), input);
    if (offer && (now[f] ?? "") !== (values[f] ?? "")) {
      lab.classList.add("det-changed");
      lab.append(el("small", now[f] ? `Now: ${now[f]}` : "Now: (empty)"));
    }
    box.append(lab);
  }
  if (c?.url && !p.locked) {
    const a = el("a", `See it on ${c.source}: ${c.page}`, "det-link");
    a.href = c.url;
    a.target = "_blank";
    a.rel = "noopener";
    box.append(a);
  }
  const values_ = () => ({ ...start, ...(drafts.get(p.id) ?? {}) });
  const pending = toApprove(p, approvedHere.all());
  // which copy to convert, when a cleaned one was made
  if (show === "review" && pending.some((f) => f.cleaned)) {
    const pickUse = el("fieldset", undefined, "imp-use");
    pickUse.append(el("legend", "Convert from"));
    for (const [v, label] of [["cleaned", "The cleaned copy (recommended)"], ["original", "The original PDF, as it is"]] as [Use, string][]) {
      const lab = el("label");
      const r = el("input");
      r.type = "radio";
      r.name = `use-${p.id}`;
      r.value = v;
      r.checked = (uses[p.id] ?? "cleaned") === v;
      r.addEventListener("change", () => {
        uses = { ...uses, [p.id]: v };
        store.set(USE_KEY, uses);
      });
      lab.append(r, document.createTextNode(` ${label}`));
      pickUse.append(lab);
    }
    box.append(pickUse);
  }
  const tools = el("div", undefined, "org-edit-tools");
  const btn = (text: string, fn: () => void, cls = "", title = "") => {
    const b = el("button", text, cls);
    b.type = "button";
    if (title) b.title = title;
    b.addEventListener("click", fn);
    tools.append(b);
    return b;
  };
  const splittable = p.files.filter((f) => f.kind === "pdf" && (f.pages ?? 2) > 1);
  if (show !== "all" && splittable.length) {
    const target = splittable.find((f) => (f.split_pieces ?? 0) >= 2) ?? splittable[0];
    btn(target.split_pieces ? `Split (${target.split_pieces} pieces?)` : "Split…", () => host?.split(p, target), "", "Open the splitter; the pieces you save come back to Import new PDFs");
  }
  if (show === "review") {
    btn("Approve", () => void approve([{ piece: p, details: toWrite(p, values_()) }]), "primary", "Lock these details and send the PDF on to Convert");
  } else if (show === "approved") {
    btn("Back to review", () => void unapprove(p));
  } else {
    if (p.locked) btn("Unlock", () => void send("unlock", { [p.id]: {} }).then(afterSend), "", "Have your PC look it up again (nothing changes until you approve)");
    else btn("Look it up again", () => void send("recheck", { [p.id]: {} }).then(afterSend));
    btn(p.locked ? "Save" : "Save and lock", () => void send(p.locked ? "save" : "lock", { [p.id]: toWrite(p, values_()) }).then(afterSend), "primary");
  }
  // Crop score area: which part of the PDF the PC converts, saved beside it (the PDF stays as it is)
  const cropTarget = p.files.find((f) => f.kind === "pdf" && !f.musicxml && !f.rendered) ?? p.files.find((f) => f.kind === "pdf" && !f.rendered);
  if (cropTarget) {
    const said = (text: string) => {
      status(text);
      draw();
    };
    btn(cropOf(cropTarget) ? "Crop ✓" : "Crop…", () => void openCrop(p, cropTarget, said).catch((e: Error) => status(`Couldn't open the crop window: ${e.message}`, "error")),
      "det-crop", "Crop score area: choose the part of the PDF to convert");
    const c = cropOf(cropTarget);
    if (c) {
      const line = el("p", `Crop: your PC converts only ${c} of ${cropTarget.name}. The PDF itself isn't changed. `, "hint det-crop-note");
      const clear = el("button", "Clear crop", "link");
      clear.type = "button";
      clear.addEventListener("click", () =>
        void clearCrop(p, cropTarget).then(() => said(`Crop cleared for ${p.title}: your PC reads the whole PDF.`), (e: Error) => status(`Couldn't clear the crop: ${e.message}`, "error")));
      line.append(clear);
      box.append(line);
    }
  }
  btn("Open in Drive", () => void openFolder(p), "det-drive", "Open the folder holding this PDF in Google Drive");
  const pdfNow = () => scoreFiles(p)[edition]?.pdf ?? p.files.find((f) => f.kind === "pdf")?.name;
  if (pdfNow()) {
    const del = btn("Delete…", () => {
      const pdf = pdfNow();
      if (!pdf) return;
      const many = p.files.filter((f) => f.kind === "pdf").length > 1;
      ask(
        `Are you sure you want to delete ${many ? pdf : `"${p.title}"`}? Your PC moves the PDF, with its MusicXML and review files, ` +
          `to "Deleted (recoverable)" in your library folder, so you can still get it back from there.`,
        "Yes, delete",
        () => void remove(p, pdf),
      );
    }, "danger det-delete", "Take this PDF out of the library (it can be got back)");
    del.setAttribute("aria-label", `Delete ${p.title}`);
  }
  box.append(tools);
  return box;
}

async function openFolder(p: Piece): Promise<void> {
  const lib = library();
  if (!lib) return;
  if (await openPieceFolder(lib, p.id)) status(`Opened the folder for ${p.title} in Google Drive.`);
  else status(`Couldn't find the folder for ${p.title} in Drive (offline?).`, "error");
}

/** PDF review's Delete: hidden here at once; the PC moves the PDF and its files to "Deleted (recoverable)". */
async function remove(p: Piece, pdf: string): Promise<void> {
  const lib = library();
  if (!lib || busy) return;
  busy = true;
  try {
    await lib.originalRequest("delete", p.id, pdf);
    deletedHere.add(pdf);
    const here = approvedHere.all();
    if (pdf in here) {
      delete here[pdf];
      approvedHere.save(here);
    }
    ticked.delete(p.id);
    if (open === p.id) open = null;
    lastDeleted = { piece: p.id, pdf, title: p.title };
    status(`Deleted ${p.title}. Your PC moves it to "Deleted (recoverable)" in your library folder within a minute or so.`);
  } catch (e) {
    status(`Couldn't delete ${p.title}: ${(e as Error).message}. Nothing changed.`, "error");
  } finally {
    busy = false;
    host?.changed();
    sortAll();
    draw();
  }
}

async function undoDelete(): Promise<void> {
  const lib = library();
  const d = lastDeleted;
  if (!lib || !d || busy) return;
  busy = true;
  try {
    await lib.originalRequest("undelete", d.piece, d.pdf);
    deletedHere.remove(d.pdf);
    lastDeleted = null;
    status(`${d.title} is back. If your PC had already moved it, it puts it back in the library within a minute or so.`);
  } catch (e) {
    status(`Couldn't undo: ${(e as Error).message}`, "error");
  } finally {
    busy = false;
    host?.changed();
    sortAll();
    draw();
  }
}

function afterSend(): void {
  open = null;
  sortAll();
  draw();
  drawWaiting();
  schedule();
}

function drawFoot(): void {
  const here = new Set(lists[show].map((p) => p.id));
  ticked = new Set([...ticked].filter((id) => here.has(id)));
  ui.actions.hidden = show !== "review" || !ui.confirm.hidden;
  ui.tickSure.disabled = !lists.review.length || busy;
  ui.lock.textContent = ticked.size ? `Approve ${ticked.size.toLocaleString()} ticked` : "Approve ticked";
  ui.lock.disabled = !ticked.size || busy;
  ui.undo.hidden = !lastDeleted || !ui.confirm.hidden;
}

function ask(text: string, yes: string, then: () => void): void {
  ui.confirmText.textContent = text;
  ui.yes.textContent = yes;
  onYes = then;
  ui.confirm.hidden = false;
  ui.actions.hidden = true;
  ui.yes.focus();
}

function endAsk(): void {
  ui.confirm.hidden = true;
  onYes = null;
  drawFoot();
}

// ---- wiring ----

for (const t of ui.tabs)
  t.addEventListener("click", () => {
    show = t.dataset.show as Show;
    limit = PAGE;
    open = null;
    endAsk();
    draw();
  });
let typing = 0;
ui.search.addEventListener("input", () => {
  clearTimeout(typing);
  typing = window.setTimeout(() => {
    query = ui.search.value;
    limit = PAGE;
    draw();
  }, 150);
});
ui.tickSure.addEventListener("click", () => {
  for (const p of shownIn("review")) ticked.add(p.id);
  draw();
});
ui.lock.addEventListener("click", () => {
  const pieces = lists.review.filter((p) => ticked.has(p.id));
  const sure = pieces.filter((p) => !p.locked && checkOf(p)?.sure && changes(p, checkOf(p)).length).length;
  ask(
    `Approve ${plural(pieces.length, "piece")}? Their PDFs go on to Convert and their details are locked` +
      (sure ? ` (${sure} with the details your PC is sure of, the rest as they are).` : " as they are.") +
      " You can take an approval back from the Approved tab.",
    "Yes, approve",
    () =>
      void approve(
        pieces.map((p) => {
          const c = checkOf(p);
          const take = !p.locked && c?.sure;
          return { piece: p, details: toWrite(p, { ...(take ? suggested(p, c) : current(p)), ...(drafts.get(p.id) ?? {}) }) };
        }),
      ),
  );
});
ui.no.addEventListener("click", endAsk);
ui.undo.addEventListener("click", () => void undoDelete());
ui.yes.addEventListener("click", () => {
  const then = onYes;
  endAsk();
  then?.();
});
