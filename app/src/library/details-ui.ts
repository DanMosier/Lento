/**
 * The "Details" window in the Library: what your PC found on IMSLP (or MusicBrainz) about each piece already in the
 * library, beside its details now. Take a suggestion (changing it first if you like) or keep your own: either way
 * the piece is locked, and the PC's check never touches it again until you unlock it here. The app can't change the
 * PC's files, so locks go to the PC's watcher as requests in requests/, and it answers in requests/_details.json.
 */
import { $, store } from "../core/app";
import { library } from "../core/library/connection";
import { pcOnline, type PcStatus, type Piece } from "../core/library/model";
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
  sortOut,
  suggested,
  toWrite,
  type Answers,
  type CheckFile,
  type Details,
  type Lists,
  type Sent,
  type Show,
  type Step,
} from "./details";

interface Host {
  /** The library's pieces (library.json as this device last loaded it). */
  pieces(): Piece[];
  /** The PC changed library.json (after a lock): load it again. */
  refresh(): Promise<void> | void;
}

const ui = {
  dialog: $<HTMLDialogElement>("lib-det"),
  close: $<HTMLButtonElement>("lib-det-close"),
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
};

const PAGE = 60; // rows drawn at a time; "Show more" adds the next
const POLL_MS = 10_000;
const SENT_KEY = "library.detailsSent";

let host: Host | null = null;
let checks: CheckFile | null = null;
let pc: PcStatus | null = null;
let sent: Record<string, Sent> = store.get<Record<string, Sent>>(SENT_KEY) ?? {};
let lists: Lists = { review: [], same: [], none: [], locked: [] };
let show: Show = "review";
let query = "";
let limit = PAGE;
let open: string | null = null; // the piece whose editor is open
const drafts = new Map<string, Details>(); // editor values not sent yet, by piece
let ticked = new Set<string>();
let onYes: (() => void) | null = null;
let poll = 0;
let loading = false;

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

export function openDetails(): void {
  if (!ui.dialog.open) ui.dialog.showModal();
  limit = PAGE;
  sortAll();
  draw();
  void load();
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
    pc = st;
    takeAnswers(answers as Answers | null);
    if (!Object.keys(sent).length) status("");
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

/** While a lock is on its way and the window is open, look for the PC's answer every few seconds. */
function schedule(): void {
  clearTimeout(poll);
  if (!Object.keys(sent).length || !ui.dialog.open) return;
  poll = window.setTimeout(async () => {
    const lib = library();
    if (!lib || !ui.dialog.open) return;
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
  status(`Sent ${plural(n, "piece")}. Waiting for your PC${min >= 1 ? ` (${min} min so far)` : ""}…${off}`);
}

async function send(step: Step, pieces: Record<string, Details>): Promise<void> {
  const lib = library();
  if (!lib || !Object.keys(pieces).length) return;
  const req = newRequest(step, pieces);
  ui.lock.disabled = true;
  try {
    await lib.sendRequest(requestFile(req), req);
    const next = { ...sent };
    for (const [pid, d] of Object.entries(pieces)) {
      next[pid] = { id: req.id, step, sent: Date.now(), details: d };
      drafts.delete(pid);
      ticked.delete(pid);
    }
    saveSent(next);
    if (open && pieces[open]) open = null;
    sortAll();
    draw();
    drawWaiting();
    schedule();
  } catch (e) {
    status(`Couldn't send it: ${(e as Error).message}`, "error");
    drawFoot();
  }
}

// ---- drawing ----

function sortAll(): void {
  lists = sortOut(host?.pieces() ?? [], checks ?? { pieces: {} }, sent);
}

function draw(): void {
  ui.progress.textContent = progress(checks) + (pc && !pcOnline(pc) ? " Your PC looks off right now." : "");
  for (const t of ui.tabs) {
    const s = t.dataset.show as Show;
    t.querySelector(".lib-count")!.textContent = lists[s].length ? lists[s].length.toLocaleString() : "";
    t.setAttribute("aria-selected", String(s === show));
  }
  const all = checks?.pieces ?? {};
  ui.hint.textContent =
    show === "review"
      ? lists.review.length
        ? "Your PC found fuller details for these. Tap one to see them beside yours and change any, then lock it. Locked pieces are never checked again until you unlock them."
        : checks?.total == null
          ? "Nothing yet: what your PC finds shows up here."
          : "Nothing to review right now."
      : show === "same"
        ? "What your PC found says nothing these don't already. Lock them so they're not checked again."
        : show === "none"
          ? "Your PC didn't find these on IMSLP or MusicBrainz. Fill in what you know and lock them, or ask for another look."
          : "Locked: the check leaves these alone. Tap one to change its details, or unlock it to have it checked again.";
  const list = search(lists[show], checks ?? { pieces: {} }, query);
  const frag = document.createDocumentFragment();
  for (const p of list.slice(0, limit)) frag.append(rowEl(p, all));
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
  if (!list.length) frag.append(el("li", query ? "Nothing matches." : "None here.", "org-empty"));
  ui.list.replaceChildren(frag);
  drawFoot();
}

function rowEl(p: Piece, all: CheckFile["pieces"]): HTMLLIElement {
  const c = all[p.id];
  const li = el("li", undefined, "org-item det-item");
  li.dataset.id = p.id;
  const line = el("div", undefined, "org-line");
  const waiting = sent[p.id];
  if (show !== "locked" && !waiting) {
    const tick = el("label", undefined, "org-tick");
    const box = el("input");
    box.type = "checkbox";
    box.checked = ticked.has(p.id);
    box.setAttribute("aria-label", `Lock ${p.title}`);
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
  const newTitle = show === "review" || show === "same" ? (c?.found?.title ?? p.title) : (waiting?.details?.title ?? p.title);
  const top = el("span", undefined, "org-new");
  top.append(el("strong", newTitle));
  if (waiting) top.append(el("span", waiting.step === "unlock" ? "unlocking…" : "locking…", "org-tag"));
  head.append(top);
  const was = show === "review" && diff.some((d) => d.field === "title") ? `Now: ${p.title} · ${p.composer}` : p.composer;
  head.append(el("small", was, "org-from"));
  if (show === "review" && c) {
    const more = diff.filter((d) => d.field !== "title").map((d) => LABELS[d.field].toLowerCase());
    const src = el("small", undefined, "det-src");
    src.append(el("span", c.sure ? `${c.source} · sure` : `${c.source} · less sure, check it`, c.sure ? "det-sure" : "det-maybe"));
    if (more.length) src.append(document.createTextNode(` · adds ${more.join(", ")}`));
    head.append(src);
  }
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

type Pane = "details" | "pdf" | "musicxml";
let pane: Pane = "details"; // the editor tab last used, kept while moving between pieces
let edition = 0; // which of a piece's PDFs the PDF and MusicXML tabs show

/** The piece's details, with tabs to look at its PDF and MusicXML while deciding on them. */
function editor(p: Piece, c: CheckFile["pieces"][string] | undefined): HTMLElement {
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
  const frame = el("div");
  view.append(pick, frame);
  const box = details(p, c);
  const path = (k: "pdf" | "musicxml") => {
    const name = files[edition]?.[k];
    return name ? `pieces/${p.id}/${name}` : "";
  };
  const showPane = (next: Pane) => {
    pane = next;
    for (const b of tabs.children) {
      const k = (b as HTMLElement).dataset.pane as Pane;
      b.setAttribute("aria-selected", String(k === next));
      if (k !== "details") {
        (b as HTMLButtonElement).disabled = !path(k);
        (b as HTMLButtonElement).title = path(k) ? "" : k === "pdf" ? "No PDF for this piece" : "No MusicXML for this piece";
      }
    }
    if (next !== "details" && !path(next)) pane = "details";
    box.hidden = pane !== "details";
    view.hidden = pane === "details";
    if (pane === "details") cancelPreview();
    else void preview(frame, path(pane), pane, "This file isn't in Drive any more (moved or renamed since?). Press Refresh in the Library.");
  };
  for (const [k, label] of [["details", "Details"], ["pdf", "PDF"], ["musicxml", "MusicXML"]] as [Pane, string][]) {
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

function details(p: Piece, c: CheckFile["pieces"][string] | undefined): HTMLElement {
  const box = el("div", undefined, "org-edit det-edit");
  const now = current(p);
  const start = show === "review" || show === "same" ? suggested(p, c) : now;
  const values: Details = { ...start, ...(drafts.get(p.id) ?? {}) };
  for (const f of FIELDS) {
    const lab = el("label", undefined, "org-field");
    const input = el("input");
    input.value = values[f] ?? "";
    input.spellcheck = false;
    input.setAttribute("autocomplete", "off");
    input.addEventListener("input", () => {
      drafts.set(p.id, { ...(drafts.get(p.id) ?? {}), [f]: input.value });
      saveBtn.disabled = show === "locked" && !Object.keys(toWrite(p, { ...start, ...drafts.get(p.id) })).length;
    });
    lab.append(el("span", LABELS[f]), input);
    if ((show === "review" || show === "same") && (now[f] ?? "") !== (values[f] ?? "")) {
      lab.classList.add("det-changed");
      lab.append(el("small", now[f] ? `Now: ${now[f]}` : "Now: (empty)"));
    }
    box.append(lab);
  }
  if (c?.url && show !== "locked") {
    const a = el("a", `See it on ${c.source}: ${c.page}`, "det-link");
    a.href = c.url;
    a.target = "_blank";
    a.rel = "noopener";
    box.append(a);
  }
  const tools = el("div", undefined, "org-edit-tools");
  const values_ = () => ({ ...start, ...(drafts.get(p.id) ?? {}) });
  const second = el("button");
  second.type = "button";
  const saveBtn = el("button", undefined, "primary");
  saveBtn.type = "button";
  if (show === "locked") {
    second.textContent = "Unlock";
    second.title = "Have your PC check it again (nothing changes until you approve)";
    second.addEventListener("click", () => void send("unlock", { [p.id]: {} }));
    saveBtn.textContent = "Save";
    saveBtn.disabled = !Object.keys(toWrite(p, values_())).length;
    saveBtn.addEventListener("click", () => void send("save", { [p.id]: toWrite(p, values_()) }));
  } else if (show === "none") {
    second.textContent = "Check again";
    second.addEventListener("click", () => void send("recheck", { [p.id]: {} }));
    saveBtn.textContent = "Lock";
    saveBtn.addEventListener("click", () => void send("lock", { [p.id]: toWrite(p, values_()) }));
  } else {
    second.textContent = "Keep mine, lock";
    second.title = "Lock it with the details it has now";
    second.addEventListener("click", () => void send("lock", { [p.id]: {} }));
    saveBtn.textContent = "Use these, lock";
    saveBtn.addEventListener("click", () => void send("lock", { [p.id]: toWrite(p, values_()) }));
  }
  tools.append(second, saveBtn);
  box.append(tools);
  return box;
}

function drawFoot(): void {
  const here = new Set(lists[show].map((p) => p.id));
  ticked = new Set([...ticked].filter((id) => here.has(id)));
  ui.actions.hidden = show === "locked" || !ui.confirm.hidden;
  ui.tickSure.textContent = show === "review" ? "Tick sure ones" : "Tick all";
  ui.tickSure.disabled = !lists[show].length;
  ui.lock.textContent = ticked.size ? `Lock ${plural(ticked.size, "ticked")}` : "Lock ticked";
  ui.lock.disabled = !ticked.size;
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

ui.close.addEventListener("click", () => ui.dialog.close());
ui.dialog.addEventListener("click", (e) => {
  if (e.target === ui.dialog) ui.dialog.close(); // a tap on the backdrop
});
ui.dialog.addEventListener("close", () => {
  clearTimeout(poll);
  cancelPreview();
  endAsk();
});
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
  const all = checks?.pieces ?? {};
  const list = search(lists[show], checks ?? { pieces: {} }, query).filter((p) => !sent[p.id]);
  for (const p of list) if (show !== "review" || all[p.id]?.sure) ticked.add(p.id);
  draw();
});
ui.lock.addEventListener("click", () => {
  const all = checks?.pieces ?? {};
  const pieces = lists[show].filter((p) => ticked.has(p.id));
  const what =
    show === "review"
      ? `Lock ${plural(pieces.length, "piece")} with the details your PC found?`
      : `Lock ${plural(pieces.length, "piece")} with the details ${pieces.length === 1 ? "it has" : "they have"}?`;
  ask(`${what} Your PC won't check ${pieces.length === 1 ? "it" : "them"} again until you unlock ${pieces.length === 1 ? "it" : "them"}.`, "Yes, lock", () =>
    void send(
      "lock",
      Object.fromEntries(pieces.map((p) => [p.id, show === "review" ? toWrite(p, { ...suggested(p, all[p.id]), ...(drafts.get(p.id) ?? {}) }) : {}])),
    ),
  );
});
ui.no.addEventListener("click", endAsk);
ui.yes.addEventListener("click", () => {
  const then = onYes;
  endAsk();
  then?.();
});
