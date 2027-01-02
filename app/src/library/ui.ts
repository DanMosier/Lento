/** The Library screen: browse the score library in Google Drive and open a score into Practice. */
import { $, requestOpenScore } from "../core/app";
import { auth, cache, findLibrary, library as connect, libraryChanged, onLibraryChanged, requestedHere as requests } from "../core/library/connection";
import { fileKey, openPieceFolder, type DriveLibrary } from "../core/library/library";
import { store } from "../core/app";
import { allTags, approvedWord, isImporting, pieceImporting, musicxmlOf, requestName, type LibraryFile, type LibraryIndex, type Piece } from "../core/library/model";
import { timed } from "../core/perf";
import { cell, choices, COLUMNS, DATES, libraryRows, longDate, rangeIds, rowIds, rowKey, shortDate, sizeOf, withWorks, type ColumnId, type Filters, type Played, type Row, type Sort } from "./table";
import { scoreSize } from "../core/score-size";
import { hearLabel, openYouTube, parseYouTube } from "../core/library/youtube";
import { addToSetlist, createSetlist, favoriteIds, isFavorite, markPiecePlayed, markPlayed, setFavorite, setlists } from "../core/library/lists";
import { changeLists, currentLists, onListsChanged, syncLists } from "../core/library/lists-store";
import { closeSetlists, initSetlists, openSetlists } from "./sets-ui";
import { addToWork, liveWorks, movementLabel, workChoiceLabel, suggestionFor, WORK_KEY, workOfPiece, workViews, type WorkView } from "../core/library/works";
import { changeWorks, currentWorks, onWorksChanged, syncWorks } from "../core/library/works-store";
import { closeOnBackdrop } from "../core/backdrop";

const ROW = 48; // px, matches --row in style.css
const OVERSCAN = 8;

const ui = {
  search: $<HTMLInputElement>("lib-search"),
  genre: $<HTMLSelectElement>("lib-genre"),
  instr: $<HTMLSelectElement>("lib-instr"),
  level: $<HTMLSelectElement>("lib-level"),
  tag: $<HTMLSelectElement>("lib-tag"),
  xml: $<HTMLSelectElement>("lib-xml"),
  clear: $<HTMLButtonElement>("lib-clear"),
  refresh: $<HTMLButtonElement>("lib-refresh"),
  rebuild: $<HTMLButtonElement>("lib-rebuild"),
  status: $("lib-status"),
  table: $("lib-table"),
  head: $("lib-head"),
  body: $("lib-body"),
  detail: $<HTMLDialogElement>("lib-detail"),
  detailBody: $("lib-detail-body"),
  detailClose: $<HTMLButtonElement>("lib-detail-close"),
  setupHint: $("lib-setup-hint"),
  connect: $<HTMLButtonElement>("lib-connect"),
  tabAll: $<HTMLButtonElement>("lib-tab-all"),
  tabFav: $<HTMLButtonElement>("lib-tab-fav"),
  favCount: $("lib-fav-count"),
  setsOpen: $<HTMLButtonElement>("lib-sets-open"),
  select: $<HTMLButtonElement>("lib-select"),
  selbar: $("lib-selbar"),
  selCount: $("lib-sel-count"),
  selEdit: $<HTMLButtonElement>("lib-sel-edit"),
  selWork: $<HTMLButtonElement>("lib-sel-work"),
  selFind: $<HTMLButtonElement>("lib-sel-find"),
  selClear: $<HTMLButtonElement>("lib-sel-clear"),
  selDone: $<HTMLButtonElement>("lib-sel-done"),
};

let index: LibraryIndex | null = null;
let offlineKeys = new Set<string>();

const needsXml = (f: LibraryFile) => f.kind === "pdf" && !f.musicxml;
const isRequested = (f: LibraryFile) => !!f.requested || requests.all().has(requestName(f));

function status(text: string, kind: "info" | "error" = "info"): void {
  ui.status.textContent = text;
  ui.status.dataset.kind = kind;
}

function setup(): DriveLibrary | null {
  const lib = connect();
  ui.setupHint.hidden = !!lib;
  ui.table.hidden = !lib;
  if (!lib) status("Your library isn't connected yet.");
  return lib;
}

/**
 * Looks for a newer library.json in Drive without being asked (the PC's watcher rewrites it after conversions and
 * changes). Only while already signed in, so it never opens Google's sign-in window by itself.
 */
async function checkForUpdate(): Promise<void> {
  const lib = connect();
  if (!lib || !auth.signedIn || checking || ui.refresh.disabled) return;
  checking = true;
  try {
    const fresh = await lib.newerIndex();
    if (!fresh || ui.refresh.disabled) return;
    await loaded(fresh);
  } catch {
    /* offline: the saved copy stays, and Refresh says what's wrong */
  } finally {
    checking = false;
  }
}
let checking = false;

/** Shows a newly fetched index. */
async function loaded(fresh: LibraryIndex): Promise<void> {
  index = fresh;
  offlineKeys = new Set(await cache.keys());
  const stillWaiting = new Set(index.pieces.flatMap((p) => p.files.filter(needsXml).map(requestName)));
  const mine = requests.all();
  for (const r of [...mine]) if (!stillWaiting.has(r)) mine.delete(r);
  requests.save(mine);
  menus();
  render();
  fitTable();
  libraryChanged();
}

async function refresh(): Promise<void> {
  const lib = setup();
  if (!lib) return;
  ui.refresh.disabled = true;
  status("Loading the library from Google Drive…");
  try {
    await loaded(await lib.loadIndex());
    void syncLists(true);
    void syncWorks(true);
  } catch (e) {
    status((e as Error).message, "error");
  } finally {
    ui.refresh.disabled = false;
  }
}

const REBUILD_WAIT_MS = 180_000; // how long to keep looking for the PC's new library.json
const REBUILD_LOOK_MS = 5_000;

/** Asks the PC to rebuild library.json now, then looks for the new one every few seconds and shows it on arrival. */
async function rebuildNow(): Promise<void> {
  const lib = setup();
  if (!lib) return;
  ui.rebuild.disabled = true;
  try {
    await lib.askRebuild();
  } catch {
    status("Couldn't send the request (offline, or not signed in to Google Drive).", "error");
    ui.rebuild.disabled = false;
    return;
  }
  const asked = Date.now();
  status("Asked your PC to rebuild the library. It shows here by itself when it arrives.");
  try {
    while (Date.now() - asked < REBUILD_WAIT_MS) {
      await new Promise((r) => setTimeout(r, REBUILD_LOOK_MS));
      const fresh = await lib.newerIndex(true).catch(() => null);
      if (fresh) {
        await loaded(fresh);
        status(`Library updated, ${Math.round((Date.now() - asked) / 1000)} s after asking.`);
        return;
      }
    }
    status("No new library yet after 3 minutes. Is the PC on? Settings › Your PC shows what it is doing.", "error");
  } finally {
    ui.rebuild.disabled = false;
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (text) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function edition(f: LibraryFile): string {
  return f.edition || f.variant;
}

function button(text: string, cls: string | undefined, onClick: (b: HTMLButtonElement) => void, title?: string): HTMLButtonElement {
  const b = el("button", text, cls);
  b.type = "button";
  if (title) b.title = title;
  b.addEventListener("click", () => onClick(b));
  return b;
}

const QUALITY: Record<string, string> = {
  REVIEW: "Converted automatically: some measures may be wrong",
  UNRELIABLE: "Converted automatically and probably wrong in many places",
};

// the title column shrinks on a phone so some of the next column shows, which says "scroll sideways"
ui.table.style.setProperty("--cols", COLUMNS.map((c, i) => (i ? `${c.width}px` : `min(${c.width}px, 44vw)`)).join(" "));
// a fixed row size lets the browser lay out each row on its own (see contain in style.css)
ui.table.style.setProperty("--roww", `calc(min(${COLUMNS[0].width}px, 44vw) + ${COLUMNS.slice(1).reduce((s, c) => s + c.width, 0)}px)`);
let sort: Sort = store.get<Sort>("library.sort") ?? { by: "composer", desc: false };
if (!COLUMNS.some((c) => c.id === sort.by)) sort = { by: "composer", desc: false }; // saved before that column was hidden
let shown: Row[] = [];
let views = new Map<string, WorkView>(); // live works with movements in the library, by work id
let opened = new Map<string, boolean>(); // works opened or closed by hand
let selecting = false;
const selected = new Set<string>(); // piece ids ticked in Select mode
let open: Piece | null = null; // the piece in the details window
let openFrom: string | null = null; // the setlist it was opened from, if any
let view: "all" | "fav" = store.get<"all" | "fav">("library.view") ?? "all";
let byId = new Map<string, Piece>();
let played: Played = {}; // when each piece and work was last played

function fill(sel: HTMLSelectElement, all: string, values: string[]): void {
  const chosen = sel.value;
  sel.replaceChildren(new Option(all, ""), ...values.map((v) => new Option(v, v, false, v === chosen)));
  sel.hidden = values.length === 0;
  if (!values.includes(chosen)) sel.value = "";
}

function filters(): Filters {
  return { query: ui.search.value, genre: ui.genre.value, instrumentation: ui.instr.value, level: ui.level.value, tag: ui.tag.value, musicxml: ui.xml.value };
}

/** Rebuilds the filter menus (after a new index). */
function menus(): void {
  if (!index) return;
  byId = new Map(index.pieces.map((p) => [p.id, p]));
  views = workViews(currentWorks(), byId);
  tabs();
  fill(ui.genre, "Every genre / era", choices(index.pieces, "genre"));
  fill(ui.instr, "Any instrumentation", choices(index.pieces, "instrumentation"));
  fill(ui.level, "Every level", choices(index.pieces, "level"));
  fill(ui.tag, "Every technique", allTags(index.pieces));
}

let headed = ""; // the sort the column headings show

function header(): void {
  const now = `${sort.by}:${sort.desc}`;
  if (now === headed) return;
  headed = now;
  ui.head.replaceChildren(
    ...COLUMNS.map((c) => {
      const h = el("div", undefined, "lib-cell");
      h.setAttribute("role", "columnheader");
      if (sort.by === c.id) h.setAttribute("aria-sort", sort.desc ? "descending" : "ascending");
      const b = el("button", c.label);
      b.type = "button";
      b.title = `Sort by ${(c.long ?? c.label).toLowerCase()}`;
      b.addEventListener("click", () => sortBy(c.id));
      h.append(b);
      return h;
    }),
  );
}

function sortBy(id: ColumnId): void {
  sort = sort.by === id ? { by: id, desc: !sort.desc } : { by: id, desc: DATES.has(id) }; // newest first
  store.set("library.sort", sort);
  render();
}

function render(): void {
  if (!index) return;
  void timed("library-render", renderNow);
  if (open && ui.detail.open) showDetail(open, openFrom); // its buttons may have changed
}

function renderNow(): void {
  if (!index) return;
  // read before anything is changed: asking for a size after a change makes the browser lay the page out there and then
  const at = { top: ui.table.scrollTop, h: ui.table.clientHeight || 600 };
  const f = filters();
  played = withWorks(currentLists().played ?? {}, views);
  const got = libraryRows(index.pieces, views, f, sort, { opened, favorites: view === "fav" ? favoriteIds(currentLists()) : undefined, played });
  shown = got.rows;
  ui.clear.hidden = !(f.genre || f.instrumentation || f.level || f.tag || f.musicxml);
  const when = index.generated ? ` · updated ${new Date(index.generated).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : "";
  const what = view === "fav" ? "favorites" : "pieces";
  const works = views.size && view === "all" ? ` (${views.size} ${views.size === 1 ? "work" : "works"} with movements)` : "";
  status(got.count === got.total ? `${got.total} ${what}${works}${view === "fav" ? "" : when}` : `${got.count} of ${got.total} ${what}`);
  header();
  ui.table.setAttribute("aria-rowcount", String(shown.length + 1));
  ui.body.style.height = `${shown.length * ROW}px`;
  drawn = "";
  if (!shown.length) {
    clearRows();
    const empty =
      view === "fav" && !got.total
        ? "No favorites yet. Tap the ☆ beside a title (or in a piece's window) to add one."
        : index.pieces.length
          ? "No pieces match. Try fewer words or clear the filters."
          : "The library is empty.";
    ui.body.replaceChildren(el("div", empty, "lib-empty"));
    ui.body.style.height = "";
  } else {
    if (!live.size) ui.body.replaceChildren(); // the "nothing here" message
    draw({ top: Math.min(at.top, Math.max(0, shown.length * ROW - at.h)), h: at.h }, true); // a shorter list can't be scrolled as far
  }
}

function tabs(): void {
  ui.tabAll.setAttribute("aria-selected", String(view === "all"));
  ui.tabFav.setAttribute("aria-selected", String(view === "fav"));
  const n = index ? index.pieces.reduce((k, p) => k + (isFavorite(currentLists(), p.id) ? 1 : 0), 0) + [...views.keys()].filter((id) => isFavorite(currentLists(), WORK_KEY + id)).length : 0;
  ui.favCount.textContent = n ? String(n) : "";
}

function showView(v: "all" | "fav"): void {
  if (v === view) return;
  view = v;
  store.set("library.view", v);
  ui.table.scrollTop = 0;
  render();
  tabs();
}

function star(b: HTMLElement, on: boolean): void {
  if (b.dataset.on === String(on)) return;
  b.dataset.on = String(on);
  b.textContent = on ? "★" : "☆";
  b.setAttribute("aria-pressed", String(on));
}

/** The first cell's button: a star; on a work's row an arrow that opens it; in Select mode a tick box. */
function mark(b: HTMLElement, r: Row): void {
  if (selecting) {
    const on = r.work ? r.work.movements.every((m) => selected.has(m.id)) : selected.has(r.p.id);
    const t = on ? "☑" : "☐";
    if (b.textContent !== t) b.textContent = t;
    b.dataset.on = String(on);
    b.setAttribute("aria-label", "Tick");
    b.setAttribute("aria-pressed", String(on));
    return;
  }
  if (r.work) {
    b.textContent = r.open ? "▾" : "▸";
    b.dataset.on = "false";
    b.setAttribute("aria-label", r.open ? "Close the movements" : "Show the movements");
    b.setAttribute("aria-pressed", String(!!r.open));
    return;
  }
  b.setAttribute("aria-label", "Favorite");
  if (b.textContent !== "★" && b.textContent !== "☆") b.dataset.on = "";
  star(b, isFavorite(currentLists(), r.p.id));
}

function toggleFavorite(p: Piece): void {
  changeLists((l) => setFavorite(l, p.id, !isFavorite(l, p.id)));
}

let drawn = ""; // the first and last row drawn, so scrolling within them does nothing

/**
 * Draws only the rows in view (plus a few either side): 2,000 pieces cost the same as 30. `anew`: the list itself has
 * changed, so the rows already there are filled again (much quicker than making new ones).
 */
function draw({ top, h } = { top: ui.table.scrollTop, h: ui.table.clientHeight || 600 }, anew = false): void {
  const from = Math.max(0, Math.floor(top / ROW) - OVERSCAN);
  const to = Math.min(shown.length, Math.ceil((top + h) / ROW) + OVERSCAN);
  const key = `${from}:${to}`;
  if (key === drawn) return;
  drawn = key;
  // rows that scrolled out are reused for the ones scrolling in: only their text and position change
  const free: HTMLElement[] = [];
  for (const [i, r] of live) if (i < from || i >= to) (free.push(r), live.delete(i));
  for (let i = from; i < to; i++) {
    const there = live.get(i);
    if (there) {
      if (anew) fillRow(there, shown[i], i);
      continue;
    }
    let r = free.pop();
    if (!r) ui.body.append((r = newRow()));
    fillRow(r, shown[i], i);
    live.set(i, r);
  }
  for (const r of free) r.remove();
}

const live = new Map<number, HTMLElement>(); // row index -> its element

function clearRows(): void {
  live.clear();
  ui.body.replaceChildren();
}

function newRow(): HTMLElement {
  const r = el("div", undefined, "lib-row");
  r.setAttribute("role", "row");
  r.tabIndex = 0;
  COLUMNS.forEach((c, k) => {
    // plain text cells (fewer elements to lay out while scrolling); only the title has a span, for two lines
    const d = el("div", undefined, `lib-c${c.numeric ? " num" : ""}${c.id === "composer" || c.id === "year" || DATES.has(c.id) ? " muted" : ""}`);
    d.setAttribute("role", "cell");
    if (k === 0) {
      const s = el("button", "☆", "lib-star");
      s.type = "button";
      s.setAttribute("aria-label", "Favorite");
      s.tabIndex = -1; // the row is the tab stop; F toggles the star from the keyboard
      d.append(s, el("span"));
    }
    r.append(d);
  });
  return r;
}

function fillRow(r: HTMLElement, row: Row, i: number): void {
  const p = row.p;
  r.setAttribute("aria-rowindex", String(i + 2));
  r.classList.toggle("work", !!row.work);
  r.classList.toggle("mvt", !!row.of);
  r.classList.toggle("odd", i % 2 === 1);
  if (row.work) r.setAttribute("aria-expanded", String(!!row.open));
  else r.removeAttribute("aria-expanded");
  r.style.transform = `translateY(${i * ROW}px)`;
  r.dataset.i = String(i);
  COLUMNS.forEach((c, k) => {
    const v = k === 0 && row.label ? row.label : k === 0 && row.work ? `${p.title} · ${row.work.movements.length} movements` : cell(p, c.id, played);
    const d = (k === 0 ? r.children[0].lastElementChild : r.children[k]) as HTMLElement;
    if (d.textContent !== v) d.textContent = v;
    if (c.id === "musicxml") d.dataset.xml = v;
    if ((d.title !== "") !== v.length > 18) d.title = v.length > 18 ? v : "";
  });
  mark(r.children[0].firstElementChild as HTMLElement, row);
}

function fitTable(): void {
  if ($("view-library").hidden) return;
  const top = ui.table.getBoundingClientRect().top;
  ui.table.style.height = `${Math.max(240, window.innerHeight - top - 12)}px`;
  drawn = "";
  if (shown.length) draw();
}

function showDetail(p: Piece, from: string | null = null): void {
  open = p;
  openFrom = from;
  const facts = el("dl", undefined, "lib-facts");
  for (const c of COLUMNS) {
    if (c.id === "title" || c.id === "composer" || c.id === "musicxml" || c.id === "editions" || c.id === "instruments" || c.id === "bars" || DATES.has(c.id)) continue;
    const v = cell(p, c.id);
    if (v) facts.append(el("dt", c.label), el("dd", v));
  }
  if (p.tags?.length) facts.append(el("dt", "Technique"), el("dd", cell(p, "tags")));
  const size = sizeOf(p);
  if (size.bars || size.instruments) facts.append(el("dt", "Size"), el("dd", scoreSize(size.instruments, size.bars)));
  if (p.notes) facts.append(el("dt", "Notes"), el("dd", p.notes));
  facts.append(el("dt", "Last played"), el("dd", playedText(p), "lib-played"));
  if (p.discovered) facts.append(el("dt", "Imported"), el("dd", longDate(p.discovered) + (pieceImporting(p) ? " · importing" : "")));
  const it = item(p);
  it.querySelector(".piece-head")?.after(listActions(p), workLine(p), facts);
  ui.detailBody.replaceChildren(it);
  if (!ui.detail.open) ui.detail.showModal();
}

/** The date and time a piece was last played, for its window. */
function playedText(p: Piece): string {
  const at = currentLists().played?.[p.id];
  return at ? longDate(new Date(at).toISOString()) : "Not yet";
}

/** A piece opened to play: in Practice, or its PDF to read. It counts for the setlist it was opened from too. */
function notePlayed(p: Piece): void {
  changeLists((l) => markPiecePlayed(openFrom ? markPlayed(l, openFrom) : l, p.id));
}

/** The star and "Add to setlist" in a piece's window. */
function listActions(p: Piece): HTMLElement {
  const row = el("div", undefined, "lib-list-actions");
  const fav = isFavorite(currentLists(), p.id);
  const s = button(fav ? "★ Favorite" : "☆ Favorite", "lib-fav-btn", () => toggleFavorite(p), fav ? "Remove from favorites" : "Add to favorites");
  s.setAttribute("aria-pressed", String(fav));
  row.append(s);
  const yt = parseYouTube(p.youtube);
  if (yt) row.append(button(hearLabel(yt), "lib-yt-btn", () => openYouTube(yt), "Open this piece's recording on YouTube (set it in Edit)"));
  const edit = button("Edit", "lib-edit-btn", (b) => void toggleEdit(p, b), "Edit this piece's details, look it up online, or delete its files");
  edit.setAttribute("aria-expanded", "false"); // shows the fold arrow
  row.append(
    button("Open in Drive", "lib-drive-btn", () => void openFolder(p), "Open this piece's folder in Google Drive, to change or add its files"),
    edit,
  );
  const sets = setlists(currentLists(), "name");
  const pick = el("select", undefined, "lib-add-set");
  pick.setAttribute("aria-label", "Add to setlist");
  pick.append(new Option("Add to setlist…", ""));
  for (const set of sets) {
    const o = new Option(set.pieces.includes(p.id) ? `✓ ${set.name}` : set.name, set.id);
    o.disabled = set.pieces.includes(p.id);
    pick.append(o);
  }
  pick.append(new Option("New setlist…", "+"));
  const make = el("form", undefined, "lib-new-set");
  make.hidden = true;
  const name = el("input");
  name.placeholder = "Setlist name";
  name.maxLength = 80;
  name.setAttribute("aria-label", "New setlist name");
  make.append(name, el("button", "Create", "primary"));
  make.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!name.value.trim()) return name.focus();
    let made = "";
    changeLists((l) => {
      const r = createSetlist(l, name.value, [p.id]);
      made = r.id;
      return r.lists;
    });
    status(`${p.title} added to ${currentLists().setlists[made]?.name ?? "the new setlist"}.`);
  });
  pick.addEventListener("change", () => {
    const id = pick.value;
    if (id === "+") {
      make.hidden = false;
      name.focus();
      return;
    }
    if (!id) return;
    changeLists((l) => addToSetlist(l, id, p.id));
    status(`${p.title} added to ${currentLists().setlists[id]?.name}.`);
  });
  row.append(pick, make);
  return row;
}

/** In a piece's window: which work it is a movement of, or "Add to work…" (and a guess from its title). */
function workLine(p: Piece): HTMLElement {
  const box = el("div", undefined, "lib-work-line");
  const w = workOfPiece(currentWorks()).get(p.id);
  const v = w && views.get(w.id);
  if (v) {
    const i = v.movements.indexOf(p);
    box.append(`Movement ${i + 1} of ${v.movements.length} in `, button(v.work.title, "link", () => void openWork(v), "Open the work: all its movements"));
    return box;
  }
  const taken = new Set(workOfPiece(currentWorks()).keys());
  const guess = index ? suggestionFor(p, index.pieces, taken) : null;
  if (guess)
    box.append(
      `Looks like a movement of "${guess.title}" (with ${guess.pieces.length - 1} more). `,
      button("Group them", "link", () => void groupAs(guess.title, guess.pieces), `Make these ${guess.pieces.length} pieces movements of one work`),
    );
  const works = liveWorks(currentWorks()).filter((x) => views.has(x.id));
  if (works.length) {
    const pick = el("select", undefined, "lib-add-work");
    pick.setAttribute("aria-label", "Add to work");
    pick.append(new Option("Add to work…", ""));
    const mine = works.filter((x) => views.get(x.id)!.piece.composer === p.composer);
    for (const x of [...mine, ...works.filter((x) => !mine.includes(x))]) pick.append(new Option(workChoiceLabel(x.title, views.get(x.id)!.piece.composer), x.id));
    pick.addEventListener("change", () => {
      if (!pick.value) return;
      const id = pick.value;
      changeWorks((l) => addToWork(l, id, p.id));
      status(`${p.title} is now a movement of ${currentWorks().works[id]?.title}.`);
    });
    box.append(pick);
  }
  return box;
}

async function groupAs(title: string, pieces: Piece[]): Promise<void> {
  const { createWork } = await import("../core/library/works");
  let id = "";
  changeWorks((w) => {
    const r = createWork(w, title, pieces.map((x) => x.id));
    id = r.id;
    return r.works;
  });
  status(`Made "${title}" with ${pieces.length} movements.`);
  const v = views.get(id);
  if (v) void openWork(v);
}

/** The host the lazily loaded works windows use. */
function worksHost(v?: WorkView): import("./works-ui").WorksHost {
  return {
    item,
    showPiece: (p) => showDetail(p),
    showWork: (id) => {
      const w = views.get(id);
      if (w) void openWork(w);
    },
    editAll: (pieces) => void editMany(pieces),
    isFavorite: () => !!v && isFavorite(currentLists(), WORK_KEY + v.work.id),
    toggleFavorite: () => v && changeLists((l) => setFavorite(l, WORK_KEY + v.work.id, !isFavorite(l, WORK_KEY + v.work.id))),
    say: (t) => status(t),
    close: closeDetail,
  };
}

let openWorkId: string | null = null; // the work in the details window

/** A work's window: its movements, each ready to practise. */
async function openWork(v: WorkView): Promise<void> {
  const { workWindow } = await import("./works-ui");
  open = null;
  openWorkId = v.work.id;
  ui.detailBody.replaceChildren(workWindow(v, worksHost(v)));
  if (!ui.detail.open) ui.detail.showModal();
}

/** Opens any lazily made panel in the details window. */
function panel(content: HTMLElement): void {
  open = null;
  openWorkId = null;
  ui.detailBody.replaceChildren(content);
  if (!ui.detail.open) ui.detail.showModal();
}

/** Edit details of several pieces together (Select mode, or a work's "Edit all movements"). */
async function editMany(pieces: Piece[]): Promise<void> {
  if (!pieces.length) return;
  if (pieces.length === 1) return showDetail(pieces[0]);
  const { batchPanel } = await import("./edit");
  panel(batchPanel(pieces, { refresh: () => void checkForUpdate(), pieces: () => index?.pieces ?? [] }));
}

// ---- Select mode: tick pieces to edit them together or make them a work ----

let anchor = ""; // the row last ticked by hand, where a Shift+click range starts

/** Ticks or unticks a row; with Shift, every row from the last one ticked to this one gets this row's new state. */
function tick(row: Row, range = false): void {
  const on = !rowIds(row).every((id) => selected.has(id));
  const from = range && anchor ? shown.findIndex((r) => rowKey(r) === anchor) : -1;
  const ids = from >= 0 ? rangeIds(shown, from, shown.indexOf(row)) : rowIds(row);
  for (const id of ids) on ? selected.add(id) : selected.delete(id);
  anchor = rowKey(row);
  selectionChanged();
}

function selectionChanged(): void {
  const n = selected.size;
  ui.selCount.textContent = n ? `${n} ticked` : "Tap pieces to tick them";
  ui.selEdit.disabled = n < 1;
  ui.selWork.disabled = n < 2;
  ui.selClear.hidden = !n;
  for (const [i, r] of live) mark(r.children[0].firstElementChild as HTMLElement, shown[i]);
}

function setSelecting(on: boolean): void {
  selecting = on;
  ui.select.setAttribute("aria-pressed", String(on));
  ui.selbar.hidden = !on;
  ui.table.classList.toggle("selecting", on);
  if (!on) selected.clear();
  anchor = "";
  selectionChanged();
  fitTable();
}

const ticked = (): Piece[] => [...selected].map((id) => byId.get(id)).filter((p): p is Piece => !!p);

ui.select.addEventListener("click", () => setSelecting(!selecting));
ui.selDone.addEventListener("click", () => setSelecting(false));
ui.selClear.addEventListener("click", () => {
  selected.clear();
  selectionChanged();
});
ui.selEdit.addEventListener("click", () => void editMany(ticked()));
ui.selWork.addEventListener("click", async () => {
  const { makeWorkPanel } = await import("./works-ui");
  panel(makeWorkPanel(ticked(), worksHost(), () => setSelecting(false)));
});
ui.selFind.addEventListener("click", async () => {
  if (!index) return;
  const { suggestionsPanel } = await import("./works-ui");
  panel(suggestionsPanel(index.pieces, new Set(workOfPiece(currentWorks()).keys()), worksHost()));
});

/** Opens or closes the piece's Edit panel (its code loads the first time, so the Library itself stays as light). */
async function toggleEdit(p: Piece, b: HTMLButtonElement): Promise<void> {
  const made = ui.detailBody.querySelector<HTMLElement>(".lib-edit");
  const show = !made || made.hidden;
  b.setAttribute("aria-expanded", String(show));
  if (made) {
    made.hidden = !show; // folded, not thrown away: what was typed is still there when it opens again
    if (show) made.scrollIntoView({ block: "nearest" });
    return;
  }
  const { editPanel } = await import("./edit");
  if (open?.id !== p.id) return;
  const box = editPanel(p, { refresh: () => void checkForUpdate(), pieces: () => index?.pieces ?? [] });
  // the box is taller than the window, so it has its own title bar that stays in reach, with a down arrow to fold it
  const bar = el("div", undefined, "lib-edit-bar");
  bar.append(el("strong", "Edit"), button("Hide ▾", "lib-edit-hide", () => void toggleEdit(p, b).then(() => b.focus()), "Fold the Edit box away"));
  box.prepend(bar);
  ui.detailBody.querySelector(".lib-facts")?.after(box);
  box.scrollIntoView({ block: "nearest" });
}

async function openFolder(p: Piece): Promise<void> {
  const lib = setup();
  if (!lib) return;
  if (await openPieceFolder(lib, p.id)) status(`${p.title}: folder opened in Google Drive.`);
  else status(`Couldn't find the folder for ${p.title} in Drive (offline?).`, "error");
}

function item(p: Piece): HTMLLIElement {
  const li = el("li", undefined, "piece");
  const head = el("div", undefined, "piece-head");
  head.append(el("strong", p.title), el("span", [p.composer, p.catalog_no, p.key].filter(Boolean).join(" · "), "piece-meta"));
  li.append(head);
  if (p.tags?.length) li.append(el("div", p.tags.join(" · "), "piece-tags"));
  const files = el("div", undefined, "piece-files");
  for (const f of p.files) {
    const row = el("div", undefined, "edition");
    const name = edition(f);
    if (p.files.length > 1 && name) row.append(el("span", name, "edition-name"));
    const xml = musicxmlOf(f);
    if (xml) {
      const key = fileKey(p, xml);
      const b = button("Practice", "primary", (b) => void openFile(p, xml, b, f), offlineKeys.has(key) ? "Saved on this device, opens offline" : undefined);
      if (offlineKeys.has(key)) b.append(el("span", " ✓", "saved"));
      row.append(b, button("Open in Flat", "lib-flat", (b) => void openInFlat(p, xml, b), "Open this MusicXML in Flat's online editor (flat.io)"));
      if (xml.from === "musescore") {
        const q = el("span", "MuseScore", "quality ok");
        q.title = "Exported from a MuseScore file, so the notes are exact";
        row.append(q);
      } else if (xml.review === "approved" || xml.review === "rejected") {
        const q = el("span", xml.review === "approved" ? approvedWord(xml).toLowerCase() : "rejected", `rv-badge ${xml.review}`);
        q.title = xml.review === "approved" ? xml.made_by === "added" ? "Added to the library by hand, not converted by Lento" : "You checked this against the PDF and approved it" : "You rejected this conversion in Import › Convert › Review";
        row.append(q);
      } else if (xml.quality && QUALITY[xml.quality]) {
        const q = el("span", xml.quality === "REVIEW" ? "check" : "unreliable", `quality ${xml.quality.toLowerCase()}`);
        q.title = QUALITY[xml.quality];
        row.append(q);
      }
      if (p.files.length > 1 && (xml.bars || xml.instruments)) row.append(el("span", scoreSize(xml.instruments, xml.bars), "edition-size"));
    }
    if (f.kind === "pdf") {
      const b = button("PDF", undefined, (b) => void openFile(p, f, b));
      if (f.rendered) b.title = "Made on your PC from the MusicXML (not a scan)";
      row.append(b);
      if (!f.rendered) row.append(...intake(p, f));
    }
    if (p.files.length > 1 && f.discovered) {
      const d = el("span", `imported ${shortDate(f.discovered)}`, "edition-size");
      d.title = [`Imported ${longDate(f.discovered)}`, f.musicxml_discovered && `MusicXML ${longDate(f.musicxml_discovered)}`].filter(Boolean).join(" · ");
      row.append(d);
    }
    if (needsXml(f)) {
      if (isRequested(f)) {
        row.append(el("span", "MusicXML requested", "requested"));
      } else {
        if (f.convert_failed) row.append(el("span", "last conversion failed", "requested"));
        row.append(
          button(f.convert_failed ? "Try again" : "Make MusicXML", "lib-make-xml", () => void beforeConvert(p, f), "Ask your PC to make MusicXML from this PDF, after splitting or cropping it if you like"),
        );
      }
    }
    files.append(row);
  }
  li.append(files);
  return li;
}

/** The window turns into "Before converting": split or crop the PDF first, or convert it as it is. */
async function beforeConvert(p: Piece, f: LibraryFile): Promise<void> {
  try {
    const { beforeConvertPanel } = await import("./before-convert");
    if (open?.id !== p.id) return; // the window moved on meanwhile
    panel(
      beforeConvertPanel(p, f, {
        convert: async (b) => {
          await request([{ piece: p, file: f }], b);
          if (ui.detail.open) showDetail(p, openFrom);
        },
        back: () => showDetail(p, openFrom),
      }),
    );
  } catch (e) {
    status(`Couldn't open that: ${(e as Error).message}`, "error");
  }
}

const LIGHT: Record<string, [string, string]> = { good: ["Good scan", "good"], check: ["Check scan", "check"], poor: ["Bad scan", "poor"] };

/** Beside a PDF: its scan as a stoplight (green good, yellow check, red bad), "Importing" while the PC is still
 * checking it, and "(n pieces?)" when it seems to hold several, which opens the splitter. */
function intake(p: Piece, f: LibraryFile): HTMLElement[] {
  const out: HTMLElement[] = [];
  const g = f.scan ? LIGHT[f.scan] : undefined;
  if (g) {
    const light = el("span", undefined, `scan-light ${g[1]}`);
    light.setAttribute("role", "img");
    light.setAttribute("aria-label", g[0]);
    light.title = [g[0], f.scan_note || (typeof f.likely === "number" ? `${Math.round(f.likely)}% likely to convert well` : ""), f.cleaned ? `cleaned copy: ${f.cleaned}` : ""].filter(Boolean).join(" · ");
    out.push(light);
  }
  if (isImporting(f)) out.push(el("span", "Importing", "requested lib-importing"));
  const n = f.split_pieces ?? 0;
  if (n >= 2) {
    const b = button(`(${n} pieces?)`, "link lib-pieces", () => void splitBook(p, f), `This PDF seems to hold ${n} pieces: open it in the splitter`);
    out.push(b);
  }
  return out;
}

async function splitBook(p: Piece, f: LibraryFile): Promise<void> {
  try {
    const { openBook } = await import("../split/open-book");
    await openBook(p, f);
  } catch (e) {
    status(`Couldn't open the splitter: ${(e as Error).message}`, "error");
  }
}

/** Opens a file: a PDF in the PDF window, a MusicXML in Practice (with `pdf`, the PDF it belongs to, to show there). */
async function openFile(p: Piece, f: LibraryFile, button: HTMLButtonElement, pdf?: LibraryFile): Promise<void> {
  const lib = setup();
  if (!lib) return;
  if (f.kind === "pdf") return openPdf(lib, p, f, button);
  button.disabled = true;
  status(`Opening ${p.title}…`);
  try {
    const got = await lib.open(p, f);
    offlineKeys.add(fileKey(p, f));
    notePlayed(p);
    closeDetail(); // before render() below, which would otherwise show it again (hidden behind Practice, blocking every tap)
    closeSetlists(); // the Setlists button reopens it on the same setlist
    requestOpenScore({ name: f.name, data: got.data!, pieceId: p.id, youtube: p.youtube, pdf: pdf?.kind === "pdf" ? async () => (await pdfData(lib, p, pdf)).data : undefined });
    status(got.offline ? `${p.title}: opened the copy saved on this device (Drive not reachable).` : `${p.title}: opened in Practice.`);
    render();
  } catch (e) {
    status((e as Error).message, "error");
  } finally {
    button.disabled = false;
  }
}

/** A PDF's bytes, kept on this device so it opens again at once and offline. */
async function pdfData(lib: DriveLibrary, p: Piece, f: LibraryFile): Promise<{ data: ArrayBuffer; link?: string }> {
  const got = await lib.open(p, f, true);
  if (!got.data) throw new Error(`couldn't get ${f.name} from Drive.`);
  return { data: got.data, link: got.link };
}

/** Reads a PDF inside Lento, over this window. */
async function openPdf(lib: DriveLibrary, p: Piece, f: LibraryFile, button: HTMLButtonElement): Promise<void> {
  button.disabled = true;
  try {
    const { showPdf } = await import("../core/pdf-window");
    notePlayed(p);
    await showPdf({ title: p.title, name: f.name, load: () => pdfData(lib, p, f) });
  } catch (e) {
    status(`Couldn't open the PDF: ${(e as Error).message}`, "error");
  } finally {
    button.disabled = false;
  }
}

/** Open in Flat: the score is saved onto this device and Flat's library opens, ready for New score › Import file
 * (Flat can't read the private Drive folder itself). */
async function openInFlat(p: Piece, f: LibraryFile, button: HTMLButtonElement): Promise<void> {
  const lib = setup();
  if (!lib) return;
  const win = window.open("", "_blank"); // now, while we still have the tap, so Flat isn't blocked as a popup
  button.disabled = true;
  status(`Getting ${p.title} for Flat…`);
  try {
    const got = await lib.open(p, f);
    if (!got.data) throw new Error(`Couldn't get ${f.name} from Drive.`);
    const { saveForFlat, FLAT_STEPS } = await import("../core/flat");
    const file = saveForFlat(got.data, f.name, p.title, win);
    status(`Saved ${file} and opened Flat. ${FLAT_STEPS}`);
  } catch (e) {
    win?.close();
    status((e as Error).message, "error");
  } finally {
    button.disabled = false;
  }
}

async function request(items: { piece: Piece; file: LibraryFile }[], button?: HTMLButtonElement): Promise<void> {
  const lib = setup();
  if (!lib || !items.length) return;
  if (button) button.disabled = true;
  status(`Asking for MusicXML for ${items[0].piece.title}…`);
  try {
    await lib.requestConversion(items);
    const mine = requests.all();
    for (const it of items) mine.add(requestName(it.file));
    requests.save(mine);
    render();
    libraryChanged();
    status('Queued. On your PC, run "lento-library convert" in the library folder; the MusicXML appears here after the next Refresh.');
  } catch (e) {
    status((e as Error).message, "error");
  } finally {
    if (button) button.disabled = false;
  }
}

let typing = 0;
ui.search.addEventListener("input", () => {
  clearTimeout(typing);
  typing = window.setTimeout(() => {
    ui.table.scrollTop = 0;
    render();
  }, 120);
});
for (const sel of [ui.genre, ui.instr, ui.level, ui.tag, ui.xml])
  sel.addEventListener("change", () => {
    ui.table.scrollTop = 0;
    render();
  });
ui.clear.addEventListener("click", () => {
  for (const sel of [ui.genre, ui.instr, ui.level, ui.tag, ui.xml]) sel.value = "";
  ui.table.scrollTop = 0;
  render();
});
let frame = 0;
ui.table.addEventListener(
  "scroll",
  () => {
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        draw();
      });
  },
  { passive: true },
);
const pick = (e: Event) => {
  const r = (e.target as HTMLElement).closest<HTMLElement>(".lib-body .lib-row");
  if (!r?.dataset.i) return;
  const row = shown[Number(r.dataset.i)];
  if (selecting) {
    const range = (e as MouseEvent).shiftKey === true;
    if (range) window.getSelection()?.removeAllRanges(); // Shift+click would select the text in between
    return tick(row, range);
  }
  const onMark = !!(e.target as HTMLElement).closest(".lib-star");
  if (row.work) {
    if (onMark) return toggleWork(row.work.work.id, !row.open);
    return void openWork(row.work);
  }
  if (onMark) toggleFavorite(row.p);
  else showDetail(row.p);
};

function toggleWork(id: string, open: boolean): void {
  opened.set(id, open);
  render();
}
ui.body.addEventListener("click", pick);
ui.body.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    pick(e);
  } else if (e.key === "f" || e.key === "F") {
    const r = (e.target as HTMLElement).closest<HTMLElement>(".lib-row");
    const row = r?.dataset.i ? shown[Number(r.dataset.i)] : null;
    if (row && !row.work) toggleFavorite(row.p);
  }
});
/** Closes the piece's window and forgets it at once (the dialog's own close event comes a moment later). */
function closeDetail(): void {
  open = null;
  openFrom = null;
  openWorkId = null;
  if (ui.detail.open) ui.detail.close();
}
ui.detailClose.addEventListener("click", closeDetail);
closeOnBackdrop(ui.detail, closeDetail);
ui.detail.addEventListener("close", () => {
  open = null;
  openFrom = null;
  openWorkId = null;
  if (home && ui.detail.parentElement !== home) home.append(ui.detail); // back into the Library view
});

const home = ui.detail.parentElement; // where the window lives in the Library view

/**
 * Opens a piece's window, the same one the Library shows, from another screen (Import › Convert › To convert). The
 * Library view is hidden there, so the window moves to the page while it's open and goes back when it closes.
 */
export function showPiece(p: Piece): void {
  if (ui.detail.closest("[hidden]")) document.body.append(ui.detail);
  showDetail(p);
}
ui.tabAll.addEventListener("click", () => showView("all"));
ui.tabFav.addEventListener("click", () => showView("fav"));
ui.setsOpen.addEventListener("click", () => openSetlists());
initSetlists({
  pieces: () => index?.pieces ?? [],
  byId: (id) => byId.get(id),
  openPiece: (p, setId) => showDetail(p, setId),
});
let listsSeen = currentLists();
onListsChanged(() => {
  const was = listsSeen;
  listsSeen = currentLists();
  if (index && was.played !== listsSeen.played) {
    if (sort.by === "played") renderNow(); // the order changes
    else {
      played = withWorks(listsSeen.played ?? {}, views);
      for (const [i, r] of live) fillRow(r, shown[i], i);
    }
    const line = ui.detailBody.querySelector(".lib-played");
    if (open && line) line.textContent = playedText(open);
  }
  // only a play noted: the piece's window stays as it is, with whatever is being edited in it
  if (was.favorites === listsSeen.favorites && was.setlists === listsSeen.setlists) return;
  tabs();
  if (!index) return;
  if (view === "fav") return render(); // the rows themselves change
  for (const [i, r] of live) mark(r.children[0].firstElementChild as HTMLElement, shown[i]);
  if (open && ui.detail.open) showDetail(open, openFrom);
  else if (openWorkId && ui.detail.open && views.has(openWorkId)) void openWork(views.get(openWorkId)!);
});
onWorksChanged(() => {
  if (!index) return;
  views = workViews(currentWorks(), byId);
  tabs();
  render();
  if (openWorkId && ui.detail.open) {
    const v = views.get(openWorkId);
    if (v) void openWork(v);
    else closeDetail();
  }
});
window.addEventListener("resize", fitTable, { passive: true });
ui.refresh.addEventListener("click", () => void refresh());
ui.rebuild.addEventListener("click", () => void rebuildNow());
ui.connect.addEventListener("click", async () => {
  ui.connect.disabled = true;
  status("Looking for your library in Google Drive…");
  try {
    if (await findLibrary()) await refresh();
    else status("Couldn't find a library (a folder with library.json) in your Drive. Choose its folder in Settings.", "error");
  } catch (e) {
    status((e as Error).message, "error");
  } finally {
    ui.connect.disabled = false;
  }
});
onLibraryChanged(() => {
  if (!$("view-library").hidden) return; // this screen caused it
  started = false; // reload the saved index next time it opens
});

let started = false;

/** Called when the user opens the tab: show the saved library straight away, even offline. */
export async function enterLibrary(): Promise<void> {
  requestAnimationFrame(fitTable);
  // other devices' favorites and setlists, after the table is up (only if already signed in: no sign-in window)
  window.setTimeout(() => {
    void syncLists(false);
    void syncWorks(false);
  }, 300);
  if (started) return void checkForUpdate();
  started = true;
  const lib = setup();
  if (!lib) {
    started = false;
    return;
  }
  try {
    index = await lib.cachedIndex();
    offlineKeys = new Set(await cache.keys());
  } catch {
    index = null;
  }
  if (index) {
    menus();
    render();
    requestAnimationFrame(fitTable);
  } else status("Press Refresh to load your library from Google Drive.");
  void checkForUpdate(); // after the saved copy, so a newer one from Drive replaces it and not the other way round
}

// coming back to the app with the Library open: the PC may have changed the library meanwhile
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && !$("view-library").hidden) void checkForUpdate();
});
