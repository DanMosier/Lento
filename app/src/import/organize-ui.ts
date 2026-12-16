/**
 * Import › Import new PDFs (formerly the Library's "To file" window): the PC's plan for filing new downloads
 * (organize-plan.csv), where each file can be checked and renamed, then imported (filed), all from the phone. The app can't change the PC's files, so what you save
 * goes to the PC's watcher as a request in requests/, and its answer comes back in requests/_organize.json.
 */
import { $, store } from "../core/app";
import { library } from "../core/library/connection";
import { pcOnline, type PcStatus } from "../core/library/model";
import { bindOrder, order, type Keys } from "./order";
import { cancelPreview, preview } from "./preview";
import {
  batches,
  destName,
  extOf,
  fileName,
  newRequest,
  parsePlan,
  PLAN_FILE,
  problems,
  pruneEdits,
  requestFile,
  RESULT_FILE,
  setEdit,
  answerTo,
  GIVE_UP_MIN,
  tickedFirst,
  toFile,
  visible,
  withEdit,
  idProblem,
  variantProblem,
  type Edit,
  type Edits,
  type OrganizeRequest,
  type OrganizeResult,
  type PlanRow,
  type Show,
  type Step,
} from "./organize";

interface Host {
  /** File names already in the library (pieces/<id>/<name>), so a clash shows before the PC refuses it. */
  taken(): Set<string>;
  /** The library index changed on the PC (after filing): reload it. */
  refresh(): void;
}

interface Pending {
  id: string;
  step: Step;
  batch?: string;
  sent: number;
}

const ui = {
  pc: $("lib-org-pc"),
  batch: $<HTMLSelectElement>("lib-org-batch"),
  replan: $<HTMLButtonElement>("lib-org-replan"),
  tabs: $("lib-org").querySelectorAll<HTMLButtonElement>(".org-tabs [data-show]"),
  search: $<HTMLInputElement>("lib-org-search"),
  hint: $("lib-org-hint"),
  list: $<HTMLUListElement>("lib-org-list"),
  filed: $<HTMLDetailsElement>("lib-org-filed"),
  filedList: $<HTMLUListElement>("lib-org-filed-list"),
  fresh: $<HTMLButtonElement>("lib-org-fresh"),
  status: $("lib-org-status"),
  unstick: $<HTMLButtonElement>("lib-org-unstick"),
  all: $<HTMLButtonElement>("lib-org-all"),
  confirm: $("lib-org-confirm"),
  confirmText: $("lib-org-confirm-text"),
  no: $<HTMLButtonElement>("lib-org-no"),
  yes: $<HTMLButtonElement>("lib-org-yes"),
  actions: $("lib-org-actions"),
  save: $<HTMLButtonElement>("lib-org-save"),
  apply: $<HTMLButtonElement>("lib-org-apply"),
  sort: $<HTMLSelectElement>("lib-org-sort"),
};

const LOADING = "Loading the plan from Drive…";
const PAGE = 80; // rows drawn at a time; "Show more" adds the next
const POLL_MS = 10_000;
const EDITS_KEY = "library.organizeEdits";
const PENDING_KEY = "library.organizePending";
const TICKED_KEY = "library.organizeTicked";

let host: Host | null = null;
let rows: PlanRow[] | null = null;
let edits: Edits = store.get<Edits>(EDITS_KEY) ?? {};
let pending: Pending | null = store.get<Pending>(PENDING_KEY);
let ticked = new Set<string>(store.get<string[]>(TICKED_KEY) ?? []); // files ticked to file first, by source
let allTickable: string[] = []; // the files Select all ticks: those to import that the list shows
let result: OrganizeResult | null = null;
let pc: PcStatus | null = null;
let batch = store.get<string>("library.organizeBatch") ?? "";
let show: Show = "move";
let query = "";
let limit = PAGE;
let editing: string | null = null; // source of the row whose editor is open
let onYes: (() => void) | null = null;
let poll = 0;
let loading = false;
let taken = new Set<string>(); // the library's file names, read when the window opens
// new downloads aren't graded until they're imported, so this list only sorts (A-Z by the downloaded file name)
const PLAN_KEYS: Keys<PlanRow> = { title: (r) => fileName(r.source), date: (r) => r.added ?? "", verdict: () => "unchecked", rank: () => 0 };
const sorting = bindOrder("plan", ui.sort, null, "az", () => {
  limit = PAGE;
  draw();
});

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (text) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function status(text: string, kind: "info" | "error" = "info"): void {
  ui.status.textContent = text;
  ui.status.dataset.kind = kind;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function saveEdits(next: Edits): void {
  edits = next;
  store.set(EDITS_KEY, edits);
}

function saveTicked(next: Set<string>): void {
  ticked = next;
  store.set(TICKED_KEY, [...ticked]);
}

function setPending(p: Pending | null): void {
  pending = p;
  store.set(PENDING_KEY, p);
}

export function initOrganize(h: Host): void {
  host = h;
}

let active = false; // the Import new PDFs tab is on screen

/** The Import new PDFs tab came on screen. */
export function openOrganize(): void {
  active = true;
  limit = PAGE;
  taken = host?.taken() ?? new Set();
  void load();
}

/** Fetches the plan, the PC's last answer and whether the PC is on. The plan is downloaded only when it changed. */
async function load(): Promise<void> {
  const lib = library();
  if (!lib) {
    rows = [];
    ui.hint.textContent = "Connect your library first (Library or Settings).";
    draw();
    return;
  }
  if (loading) return;
  loading = true;
  if (!rows) status(LOADING);
  try {
    const [plan, res, st] = await Promise.all([
      lib.readRootText(PLAN_FILE),
      lib.readRequestsJson(RESULT_FILE).catch(() => null),
      lib.pcStatus().catch(() => null),
    ]);
    rows = plan ? parsePlan(plan.text) : [];
    result = res as OrganizeResult | null;
    pc = st;
    if (!checkAnswer()) await answeredLongAgo().catch(() => false);
    saveEdits(pruneEdits(rows, edits));
    const here = new Set(rows.map((r) => r.source));
    saveTicked(new Set([...ticked].filter((t) => here.has(t)))); // filed since: no longer ticked
    if (pending) drawWaiting();
    else if (ui.status.textContent === LOADING) status(""); // keep the PC's answer, if one just came
  } catch (e) {
    status(`Couldn't load the plan: ${(e as Error).message}`, "error");
    rows ??= [];
  } finally {
    loading = false;
  }
  draw();
  schedule();
}

/** Did the PC answer the request we're waiting on? */
function checkAnswer(): boolean {
  const last = pending ? answerTo(result, pending.id) : null;
  if (!pending || !last) return false;
  setPending(null);
  ui.unstick.hidden = true;
  const probs = last.problems ?? [];
  const msg = last.message ? last.message[0].toUpperCase() + last.message.slice(1) : "Done";
  if (last.ok) status(`Your PC: ${msg}.`);
  else status(`Your PC: ${msg}.${probs.length ? ` ${probs.slice(0, 3).join(" · ")}${probs.length > 3 ? ` (and ${probs.length - 3} more)` : ""}` : ""}`, "error");
  if (last.moved) host?.refresh();
  return true;
}

/**
 * A request the PC took (its file is gone from requests/) and answered so long ago that later answers have replaced
 * its own: stop waiting for it. Older watchers kept only the latest answer, so a phone could wait for ever.
 */
async function answeredLongAgo(): Promise<boolean> {
  const lib = library();
  if (!pending || !lib || !result?.at) return false;
  if (Date.parse(result.at) < pending.sent + 60_000) return false; // the PC hasn't written anything since
  const id = pending.id;
  if ((await lib.readRequestsJson(requestFile({ id } as OrganizeRequest)).catch(() => true)) !== null) return false;
  if (!pending || pending.id !== id) return false;
  setPending(null);
  ui.unstick.hidden = true;
  status("Your PC has done what you sent (its answer was replaced by a later one).");
  return true;
}

/** While waiting on the PC and the window is open, look for its answer every few seconds. */
function schedule(): void {
  clearTimeout(poll);
  if (!pending || !active) return;
  poll = window.setTimeout(async () => {
    const lib = library();
    if (!lib || !active) return;
    try {
      [result, pc] = await Promise.all([
        lib.readRequestsJson(RESULT_FILE) as Promise<OrganizeResult | null>,
        lib.pcStatus().catch(() => pc), // on or off as it is now, not as it was when the window opened
      ]);
      if (checkAnswer() || (await answeredLongAgo())) return void load(); // the plan changed: fetch it again
      drawWaiting();
    } catch {
      /* offline for a moment: try again */
    }
    schedule();
  }, POLL_MS);
}

function drawWaiting(): void {
  if (!pending) return;
  const min = Math.floor((Date.now() - pending.sent) / 60000);
  const what = pending.step === "apply" ? "file them" : pending.step === "undo" ? "put them back" : pending.step === "plan" ? "look for new files" : "save your changes";
  const off = pc && !pcOnline(pc) ? " It looks off, or Google Drive on it hasn't caught up yet: this goes through when it does." : "";
  const busy = pc && pcOnline(pc) && pc.state === "organizing" ? ` It's working on it now${pc.current ? ` (${pc.current})` : ""}.` : "";
  status(`Sent. Waiting for your PC to ${what}${min >= 1 ? ` (${min} min so far)` : ""}…${busy || off}`);
  ui.unstick.hidden = min < GIVE_UP_MIN;
}

async function send(step: Step, b?: string, fresh = false, sources?: string[]): Promise<void> {
  const lib = library();
  if (!lib) return;
  const req = newRequest(step, fresh ? {} : { ...edits }, b, new Date(), fresh, sources);
  busy(true);
  try {
    await lib.sendRequest(requestFile(req), req);
    setPending({ id: req.id, step, batch: b, sent: Date.now() });
    drawWaiting();
    schedule();
  } catch (e) {
    status(`Couldn't send it: ${(e as Error).message}`, "error");
  } finally {
    busy(false);
    drawFoot();
  }
}

function busy(on: boolean): void {
  ui.save.disabled = ui.apply.disabled = ui.replan.disabled = on;
}

// ---- drawing ----

function shown(): PlanRow[] {
  return (rows ?? []).map((r) => withEdit(r, edits));
}

function draw(): void {
  const all = shown();
  const sums = batches(all);
  if (!sums.some((s) => s.batch === batch)) batch = sums[0]?.batch ?? "";
  ui.batch.replaceChildren(...sums.map((s) => new Option(`${s.batch} (${s.move + s.check})`, s.batch, false, s.batch === batch)));
  ui.batch.hidden = sums.length < 2;
  const pcLine = !pc ? "Your PC hasn't reported yet." : pcOnline(pc) ? "Your PC is on." : "Your PC looks off: what you send waits until it's on.";
  ui.pc.textContent = pcLine;
  ui.pc.dataset.on = String(!!pc && pcOnline(pc));

  const mine = all.filter((r) => r.batch === batch);
  const bad = problems(mine, taken);
  const go = toFile(mine, ticked);
  const counts: Record<Show, number> = {
    move: mine.filter((r) => r.action === "move").length,
    check: mine.filter((r) => r.action === "check").length,
    skip: mine.filter((r) => r.action === "skip").length,
    edited: mine.filter((r) => edits[r.source]).length,
    problems: bad.size,
  };
  for (const t of ui.tabs) {
    const s = t.dataset.show as Show;
    t.querySelector(".lib-count")!.textContent = counts[s] ? String(counts[s]) : "";
    if (s === "edited" || s === "problems") t.hidden = !counts[s] && show !== s;
    t.setAttribute("aria-selected", String(s === show));
  }

  ui.hint.textContent = !rows?.length
    ? "There's nothing waiting to be filed. Put new downloads in the inbox folder of your library (like \"inbox/New downloads\"), then press Look for new files: your PC suggests a name for each. PDFs you split in PDF review show up here by themselves."
    : show === "move"
      ? go.ticked
        ? `${plural(go.rows.length, "ticked file")} first: Import moves only ${go.rows.length === 1 ? "it" : "those"}, the rest wait for later.`
        : "Each file gets the name in bold (files sharing a piece_id share a folder). Tap one to change it, or tick some to file just those."
      : show === "check"
        ? "These aren't imported until you change them to Import: a second download, a file whose name is already taken in your library, or a scan without a name."
        : show === "skip"
          ? "These stay where they are."
          : show === "problems"
            ? "Fix these before importing: your PC won't move anything while one is wrong."
            : "Changed on this device. Save sends them to your PC.";

  const list = tickedFirst(order(visible(all, batch, show, query, edits, bad), sorting.sort, "all", PLAN_KEYS), ticked);
  // Select all: every file to import that the search shows (Clear once they all are)
  const canTick = list.filter((r) => r.action === "move");
  allTickable = canTick.map((r) => r.source);
  ui.all.hidden = show !== "move" || !canTick.length;
  const allOn = canTick.length > 0 && canTick.every((r) => ticked.has(r.source));
  ui.all.textContent = allOn ? "Clear ticks" : query ? `Select all ${canTick.length} shown` : "Select all";
  ui.all.dataset.on = String(allOn);
  const frag = document.createDocumentFragment();
  for (const r of list.slice(0, limit)) frag.append(rowEl(r, bad.get(r.source)));
  if (list.length > limit) {
    const more = el("button", `Show ${Math.min(PAGE, list.length - limit)} more (of ${list.length - limit})`, "org-more");
    more.type = "button";
    more.addEventListener("click", () => {
      limit += PAGE;
      draw();
    });
    const li = el("li");
    li.append(more);
    frag.append(li);
  }
  if (!list.length && rows?.length) frag.append(el("li", query ? "Nothing matches." : "None here.", "org-empty"));
  ui.list.replaceChildren(frag);

  drawFiled();
  drawFoot();
}

function rowEl(r: PlanRow, problem?: string): HTMLLIElement {
  const li = el("li", undefined, "org-item");
  li.dataset.source = r.source;
  if (edits[r.source]) li.classList.add("edited");
  if (problem) li.classList.add("bad");
  const head = el("button", undefined, "org-row");
  head.type = "button";
  head.setAttribute("aria-expanded", String(editing === r.source));
  fillHead(head, r, problem);
  head.addEventListener("click", () => {
    editing = editing === r.source ? null : r.source;
    draw();
  });
  const line = el("div", undefined, "org-line");
  if (r.action === "move") {
    const tick = el("label", undefined, "org-tick");
    const box = el("input");
    box.type = "checkbox";
    box.checked = ticked.has(r.source);
    box.setAttribute("aria-label", `Import ${fileName(r.source)} in this part`);
    box.addEventListener("change", () => {
      const next = new Set(ticked);
      if (box.checked) next.add(r.source);
      else next.delete(r.source);
      saveTicked(next);
      draw();
    });
    tick.append(box);
    line.append(tick);
    if (box.checked) li.classList.add("ticked");
  }
  line.append(head);
  li.append(line);
  if (editing === r.source) {
    li.append(editor(r));
    requestAnimationFrame(() => li.scrollIntoView({ block: "nearest" }));
  }
  return li;
}

function fillHead(head: HTMLElement, r: PlanRow, problem?: string): void {
  const top = el("span", undefined, "org-new");
  top.append(el("strong", r.piece_id || "(no piece_id)"), el("span", r.variant || "?", "org-variant"));
  if (edits[r.source]) top.append(el("span", "changed", "org-tag"));
  const from = el("small", fileName(r.source), "org-from");
  head.replaceChildren(top, from);
  if (r.note) head.append(el("small", r.note, "org-note"));
  if (problem) head.append(el("small", problem, "org-problem"));
}

function field(label: string, value: string, onInput: (v: string) => void, hint = ""): HTMLLabelElement {
  const lab = el("label", undefined, "org-field");
  const input = el("input");
  input.value = value;
  input.autocapitalize = "off";
  input.spellcheck = false;
  input.setAttribute("autocomplete", "off");
  input.addEventListener("input", () => onInput(input.value));
  lab.append(el("span", label), input);
  if (hint) lab.append(el("small", hint));
  return lab;
}

type Pane = "name" | "pdf" | "musicxml";
let pane: Pane = "name"; // the editor tab last used, kept while moving between files

/** This file and the ones beside it with the same name (a PDF and its MusicXML), by kind. */
function companions(r: PlanRow): { pdf?: string; musicxml?: string } {
  const stem = (src: string) => src.replace(/\.[^./]+$/, "").toLowerCase();
  const out: { pdf?: string; musicxml?: string } = {};
  for (const x of [r, ...(rows ?? []).filter((x) => x.source !== r.source && stem(x.source) === stem(r.source))]) {
    const ext = extOf(x.source);
    if (ext === ".pdf") out.pdf ??= x.source;
    else if (ext === ".mxl" || ext === ".musicxml" || ext === ".xml") out.musicxml ??= x.source;
  }
  return out;
}

function editor(r: PlanRow): HTMLElement {
  const wrap = el("div", undefined, "org-edit-wrap");
  const files = companions(r);
  const tabs = el("div", undefined, "cv-tabs org-edit-tabs");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "Show");
  const view = el("div", undefined, "org-prev");
  const box = el("div", undefined, "org-edit");
  const choices: [Pane, string, string | undefined][] = [
    ["name", "Name", r.source],
    ["pdf", "PDF", files.pdf],
    ["musicxml", "MusicXML", files.musicxml],
  ];
  if (!files[pane as "pdf" | "musicxml"] && pane !== "name") pane = "name";
  const showPane = (p: Pane) => {
    pane = p;
    for (const b of tabs.children) b.setAttribute("aria-selected", String((b as HTMLElement).dataset.pane === p));
    box.hidden = p !== "name";
    view.hidden = p === "name";
    if (p === "name") cancelPreview();
    else void preview(view, files[p]!, p);
  };
  for (const [p, label, src] of choices) {
    const b = el("button", label);
    b.type = "button";
    b.setAttribute("role", "tab");
    b.dataset.pane = p;
    b.disabled = !src;
    if (!src) b.title = p === "pdf" ? "No PDF with this name" : "No MusicXML with this name";
    b.addEventListener("click", () => showPane(p));
    tabs.append(b);
  }
  wrap.append(tabs, box, view);
  requestAnimationFrame(() => showPane(pane));
  const base = rows!.find((x) => x.source === r.source)!;
  const err = el("small", "", "org-problem");
  const change = (f: keyof Edit, v: string) => {
    saveEdits(setEdit(edits, base, f, f === "action" ? v : v.trim()));
    const now = withEdit(base, edits);
    err.textContent = now.action === "move" ? idProblem(now.piece_id) || variantProblem(now.variant) : "";
    const li = wrap.closest("li")!;
    li.classList.toggle("edited", !!edits[r.source]);
    fillHead(li.querySelector(".org-row")!, now, err.textContent || undefined);
    drawFoot(); // the counts and tabs catch up when the editor closes
  };
  const action = el("select");
  action.setAttribute("aria-label", "What to do with it");
  for (const [v, t] of [
    ["move", "Import it"],
    ["check", "Check later (don't import yet)"],
    ["skip", "Leave it where it is"],
  ])
    action.append(new Option(t, v, false, v === r.action));
  action.addEventListener("change", () => change("action", action.value));
  const act = el("label", undefined, "org-field");
  act.append(el("span", "Do"), action);
  box.append(
    act,
    field("piece_id", r.piece_id, (v) => change("piece_id", v), "composer_title, e.g. elgar_salut-damour"),
    field("variant", r.variant, (v) => change("variant", v), "score, cello, piano, cello-piano…"),
    field("Composer", r.composer, (v) => change("composer", v)),
    field("Title", r.title, (v) => change("title", v)),
    err,
  );
  const tools = el("div", undefined, "org-edit-tools");
  if (edits[r.source]) {
    const undo = el("button", "Undo my changes");
    undo.type = "button";
    undo.addEventListener("click", () => {
      const next = { ...edits };
      delete next[r.source];
      saveEdits(next);
      draw();
    });
    tools.append(undo);
  }
  const done = el("button", "Done", "primary");
  done.type = "button";
  done.addEventListener("click", () => {
    editing = null;
    draw();
  });
  tools.append(done);
  box.append(tools);
  return wrap;
}

function drawFiled(): void {
  const filed = result?.filed ?? [];
  ui.fresh.disabled = !!pending;
  ui.filedList.replaceChildren(
    ...filed.map((f) => {
      const li = el("li");
      li.append(el("span", `${f.batch} · ${plural(f.files, "file")}`));
      const back = el("button", "Put back");
      back.type = "button";
      back.disabled = !!pending;
      back.addEventListener("click", () =>
        ask(`Move the ${plural(f.files, "file")} filed from "${f.batch}" back where they were, and take them out of the library?`, "Yes, put them back", () =>
          void send("undo", f.batch),
        ),
      );
      li.append(back);
      return li;
    }),
  );
}

function drawFoot(): void {
  const n = Object.keys(edits).length;
  const go = toFile(shown().filter((r) => r.batch === batch), ticked);
  const count = go.rows.length;
  const bad = problems(go.rows, taken).size; // only what would be filed has to be right
  ui.save.textContent = n ? `Save ${plural(n, "change")}` : "Save changes";
  ui.save.disabled = !n || !!pending;
  ui.apply.textContent = go.ticked ? `Import ${count} ticked` : count ? `Import ${plural(count, "file")}` : "Import these";
  ui.apply.disabled = !count || !!bad || !!pending;
  ui.apply.title = bad ? `Fix the ${plural(bad, "file")} on the To fix tab first` : "";
  ui.replan.disabled = !!pending;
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
  ui.actions.hidden = false;
  onYes = null;
}

// ---- wiring ----

/** The tab went off screen (another tab, another screen): stop looking for the PC's answer. */
export function closeOrganize(): void {
  if (!active) return;
  active = false;
  clearTimeout(poll);
  endAsk();
}
ui.batch.addEventListener("change", () => {
  batch = ui.batch.value;
  store.set("library.organizeBatch", batch);
  limit = PAGE;
  editing = null;
  draw();
});
for (const t of ui.tabs)
  t.addEventListener("click", () => {
    show = t.dataset.show as Show;
    limit = PAGE;
    editing = null;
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
ui.save.addEventListener("click", () => void send("save"));
ui.replan.addEventListener("click", () => void send("plan"));
ui.apply.addEventListener("click", () => {
  const mine = shown().filter((r) => r.batch === batch);
  const go = toFile(mine, ticked);
  const n = go.rows.length;
  const checks = mine.filter((r) => r.action === "check").length;
  const rest = mine.filter((r) => r.action === "move").length - n;
  const left = go.ticked ? ` The other ${plural(rest, "file")} to import wait for later.` : checks ? ` The ${checks} to check stay where they are.` : "";
  ask(
    `Move ${go.ticked ? `the ${plural(n, "ticked file")}` : plural(n, "file")} from "${batch}" into your library under the names shown?${left} Your PC then checks each PDF for PDF review. You can put them back afterwards.`,
    "Yes, import them",
    () => void send("apply", batch, false, go.ticked ? go.rows.map((r) => r.source) : undefined),
  );
});
ui.fresh.addEventListener("click", () =>
  ask(
    "Make a new plan with fresh guesses for every file not yet filed? Changes saved to the plan so far are dropped (yours not yet saved too).",
    "Yes, start over",
    () => {
      saveEdits({});
      void send("plan", undefined, true);
    },
  ),
);
ui.all.addEventListener("click", () => {
  const next = new Set(ticked);
  if (ui.all.dataset.on === "true") for (const s of allTickable) next.delete(s);
  else for (const s of allTickable) next.add(s);
  saveTicked(next);
  draw();
});
ui.unstick.addEventListener("click", () => {
  // the request stays in Drive: if the PC does it later, the list shows it next time
  setPending(null);
  ui.unstick.hidden = true;
  clearTimeout(poll);
  status("Stopped waiting. If your PC still does it, you'll see it here next time you open this.");
  drawFiled();
  drawFoot();
});
ui.no.addEventListener("click", endAsk);
ui.yes.addEventListener("click", () => {
  const then = onYes;
  endAsk();
  then?.();
});

