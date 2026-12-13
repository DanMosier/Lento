/** The Library screen: browse the score library in Google Drive and open a score into Practice. */
import { $, requestOpenScore } from "../core/app";
import { auth, cache, findLibrary, library as connect, libraryChanged, onLibraryChanged, requestedHere as requests } from "../core/library/connection";
import { fileKey, openPieceFolder, type DriveLibrary } from "../core/library/library";
import { store } from "../core/app";
import { allTags, musicxmlOf, requestName, type LibraryFile, type LibraryIndex, type Piece } from "../core/library/model";
import { timed } from "../core/perf";
import { cell, choices, COLUMNS, longDate, rows, shortDate, sizeOf, type ColumnId, type Filters, type Sort } from "./table";
import { scoreSize } from "../core/score-size";
import { hearLabel, openYouTube, parseYouTube } from "../core/library/youtube";
import { addToSetlist, createSetlist, favoriteIds, isFavorite, markPlayed, setFavorite, setlists } from "../core/library/lists";
import { changeLists, currentLists, onListsChanged, syncLists } from "../core/library/lists-store";
import { closeSetlists, initSetlists, openSetlists } from "./sets-ui";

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
  } catch (e) {
    status((e as Error).message, "error");
  } finally {
    ui.refresh.disabled = false;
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
let shown: Piece[] = [];
let open: Piece | null = null; // the piece in the details window
let openFrom: string | null = null; // the setlist it was opened from, if any
let view: "all" | "fav" = store.get<"all" | "fav">("library.view") ?? "all";
let byId = new Map<string, Piece>();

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
  tabs();
  fill(ui.genre, "Every genre / era", choices(index.pieces, "genre"));
  fill(ui.instr, "Any instrumentation", choices(index.pieces, "instrumentation"));
  fill(ui.level, "Every level", choices(index.pieces, "level"));
  fill(ui.tag, "Every technique", allTags(index.pieces));
}

function header(): void {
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
  sort = sort.by === id ? { by: id, desc: !sort.desc } : { by: id, desc: id === "discovered" }; // newest first
  store.set("library.sort", sort);
  render();
}

function render(): void {
  if (!index) return;
  void timed("library-render", renderNow);
}

function renderNow(): void {
  if (!index) return;
  const f = filters();
  const favs = favoriteIds(currentLists());
  const base = view === "fav" ? index.pieces.filter((p) => favs.has(p.id)) : index.pieces;
  shown = rows(base, f, sort);
  ui.clear.hidden = !(f.genre || f.instrumentation || f.level || f.tag || f.musicxml);
  const when = index.generated ? ` · updated ${new Date(index.generated).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : "";
  const what = view === "fav" ? "favorites" : "pieces";
  status(shown.length === base.length ? `${base.length} ${what}${view === "fav" ? "" : when}` : `${shown.length} of ${base.length} ${what}`);
  header();
  ui.table.setAttribute("aria-rowcount", String(shown.length + 1));
  ui.body.style.height = `${shown.length * ROW}px`;
  drawn = "";
  clearRows();
  if (!shown.length) {
    const empty =
      view === "fav" && !base.length
        ? "No favorites yet. Tap the ☆ beside a title (or in a piece's window) to add one."
        : index.pieces.length
          ? "No pieces match. Try fewer words or clear the filters."
          : "The library is empty.";
    ui.body.replaceChildren(el("div", empty, "lib-empty"));
    ui.body.style.height = "";
  } else draw();
  if (open && ui.detail.open) showDetail(open, openFrom); // its buttons may have changed
}

function tabs(): void {
  ui.tabAll.setAttribute("aria-selected", String(view === "all"));
  ui.tabFav.setAttribute("aria-selected", String(view === "fav"));
  const n = index ? index.pieces.reduce((k, p) => k + (isFavorite(currentLists(), p.id) ? 1 : 0), 0) : 0;
  ui.favCount.textContent = n ? String(n) : "";
}

function showView(v: "all" | "fav"): void {
  if (v === view) return;
  view = v;
  store.set("library.view", v);
  tabs();
  ui.table.scrollTop = 0;
  render();
}

function star(b: HTMLElement, on: boolean): void {
  if (b.dataset.on === String(on)) return;
  b.dataset.on = String(on);
  b.textContent = on ? "★" : "☆";
  b.setAttribute("aria-pressed", String(on));
}

function toggleFavorite(p: Piece): void {
  changeLists((l) => setFavorite(l, p.id, !isFavorite(l, p.id)));
}

let drawn = ""; // the first and last row drawn, so scrolling within them does nothing

/** Draws only the rows in view (plus a few either side): 2,000 pieces cost the same as 30. */
function draw(): void {
  const top = ui.table.scrollTop;
  const h = ui.table.clientHeight || 600;
  const from = Math.max(0, Math.floor(top / ROW) - OVERSCAN);
  const to = Math.min(shown.length, Math.ceil((top + h) / ROW) + OVERSCAN);
  const key = `${from}:${to}`;
  if (key === drawn) return;
  drawn = key;
  // rows that scrolled out are reused for the ones scrolling in: only their text and position change
  const free: HTMLElement[] = [];
  for (const [i, r] of live) if (i < from || i >= to) (free.push(r), live.delete(i));
  for (let i = from; i < to; i++) {
    if (live.has(i)) continue;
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
    const d = el("div", undefined, `lib-c${c.numeric ? " num" : ""}${c.id === "composer" || c.id === "year" || c.id === "discovered" ? " muted" : ""}`);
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

function fillRow(r: HTMLElement, p: Piece, i: number): void {
  r.setAttribute("aria-rowindex", String(i + 2));
  r.style.transform = `translateY(${i * ROW}px)`;
  r.dataset.i = String(i);
  COLUMNS.forEach((c, k) => {
    const v = cell(p, c.id);
    const d = (k === 0 ? r.children[0].lastElementChild : r.children[k]) as HTMLElement;
    if (d.textContent !== v) d.textContent = v;
    if (c.id === "musicxml") d.dataset.xml = v;
    if ((d.title !== "") !== v.length > 18) d.title = v.length > 18 ? v : "";
  });
  star(r.children[0].firstElementChild as HTMLElement, isFavorite(currentLists(), p.id));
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
    if (c.id === "title" || c.id === "composer" || c.id === "musicxml" || c.id === "editions" || c.id === "instruments" || c.id === "bars" || c.id === "discovered") continue;
    const v = cell(p, c.id);
    if (v) facts.append(el("dt", c.label), el("dd", v));
  }
  const size = sizeOf(p);
  if (size.bars || size.instruments) facts.append(el("dt", "Size"), el("dd", scoreSize(size.instruments, size.bars)));
  if (p.catalog_no) facts.append(el("dt", "Catalogue"), el("dd", p.catalog_no));
  if (p.notes) facts.append(el("dt", "Notes"), el("dd", p.notes));
  if (p.discovered) facts.append(el("dt", "Found"), el("dd", longDate(p.discovered)));
  const it = item(p);
  it.querySelector(".piece-head")?.after(listActions(p), facts);
  ui.detailBody.replaceChildren(it);
  if (!ui.detail.open) ui.detail.showModal();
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
  row.append(
    button("Open in Drive", "lib-drive-btn", () => void openFolder(p), "Open this piece's folder in Google Drive, to change or add its files"),
    button("Edit", "lib-edit-btn", (b) => void toggleEdit(p, b), "Edit this piece's details, look it up online, or delete its files"),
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

/** Opens or closes the piece's Edit panel (its code loads the first time, so the Library itself stays as light). */
async function toggleEdit(p: Piece, b: HTMLButtonElement): Promise<void> {
  const shown = ui.detailBody.querySelector(".lib-edit");
  b.setAttribute("aria-expanded", String(!shown));
  if (shown) return shown.remove();
  const { editPanel } = await import("./edit");
  if (open?.id !== p.id) return;
  const panel = editPanel(p, { refresh: () => void checkForUpdate() });
  ui.detailBody.querySelector(".lib-facts")?.after(panel);
  panel.scrollIntoView({ block: "nearest" });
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
      const b = button("Practice", "primary", (b) => void openFile(p, xml, b), offlineKeys.has(key) ? "Saved on this device, opens offline" : undefined);
      if (offlineKeys.has(key)) b.append(el("span", " ✓", "saved"));
      row.append(b);
      if (xml.from === "musescore") {
        const q = el("span", "MuseScore", "quality ok");
        q.title = "Exported from a MuseScore file, so the notes are exact";
        row.append(q);
      } else if (xml.review === "approved" || xml.review === "rejected") {
        const q = el("span", xml.review === "approved" ? "approved" : "rejected", `rv-badge ${xml.review}`);
        q.title = xml.review === "approved" ? "You checked this against the PDF and approved it" : "You rejected this conversion in Import › Convert › Review";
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
    }
    if (p.files.length > 1 && f.discovered) {
      const d = el("span", `found ${shortDate(f.discovered)}`, "edition-size");
      d.title = [`Found ${longDate(f.discovered)}`, f.musicxml_discovered && `MusicXML ${longDate(f.musicxml_discovered)}`].filter(Boolean).join(" · ");
      row.append(d);
    }
    if (needsXml(f)) {
      if (isRequested(f)) {
        row.append(el("span", "MusicXML requested", "requested"));
      } else {
        if (f.convert_failed) row.append(el("span", "last conversion failed", "requested"));
        row.append(
          button(f.convert_failed ? "Try again" : "Make MusicXML", undefined, (b) => void request([{ piece: p, file: f }], b), "Ask your PC to make MusicXML from this PDF with homr"),
        );
      }
    }
    files.append(row);
  }
  li.append(files);
  return li;
}

async function openFile(p: Piece, f: LibraryFile, button: HTMLButtonElement): Promise<void> {
  const lib = setup();
  if (!lib) return;
  // Open the window now, while we still have the click, so the PDF isn't blocked as a popup.
  const win = f.kind === "pdf" ? window.open("", "_blank") : null;
  button.disabled = true;
  status(`Opening ${p.title}…`);
  try {
    const got = await lib.open(p, f);
    if (f.kind === "pdf") {
      if (got.link && openFrom) changeLists((l) => markPlayed(l, openFrom!));
      if (got.link && win) win.location.href = got.link;
      else win?.close();
      status(got.link ? `${p.title}: PDF opened in a new tab.` : "Could not get a link to that PDF.");
      return;
    }
    offlineKeys.add(fileKey(p, f));
    if (openFrom) changeLists((l) => markPlayed(l, openFrom!));
    closeDetail(); // before render() below, which would otherwise show it again (hidden behind Practice, blocking every tap)
    closeSetlists(); // the Setlists button reopens it on the same setlist
    requestOpenScore({ name: f.name, data: got.data!, pieceId: p.id, youtube: p.youtube });
    status(got.offline ? `${p.title}: opened the copy saved on this device (Drive not reachable).` : `${p.title}: opened in Practice.`);
    render();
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
  const p = shown[Number(r.dataset.i)];
  if ((e.target as HTMLElement).closest(".lib-star")) toggleFavorite(p);
  else showDetail(p);
};
ui.body.addEventListener("click", pick);
ui.body.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    pick(e);
  } else if (e.key === "f" || e.key === "F") {
    const r = (e.target as HTMLElement).closest<HTMLElement>(".lib-row");
    if (r?.dataset.i) toggleFavorite(shown[Number(r.dataset.i)]);
  }
});
/** Closes the piece's window and forgets it at once (the dialog's own close event comes a moment later). */
function closeDetail(): void {
  open = null;
  openFrom = null;
  if (ui.detail.open) ui.detail.close();
}
ui.detailClose.addEventListener("click", closeDetail);
ui.detail.addEventListener("click", (e) => {
  if (e.target === ui.detail) closeDetail(); // a tap on the backdrop
});
ui.detail.addEventListener("close", () => {
  open = null;
  openFrom = null;
});
ui.tabAll.addEventListener("click", () => showView("all"));
ui.tabFav.addEventListener("click", () => showView("fav"));
ui.setsOpen.addEventListener("click", () => openSetlists());
initSetlists({
  pieces: () => index?.pieces ?? [],
  byId: (id) => byId.get(id),
  openPiece: (p, setId) => showDetail(p, setId),
});
onListsChanged(() => {
  tabs();
  if (!index) return;
  if (view === "fav") return render(); // the rows themselves change
  for (const [i, r] of live) star(r.children[0].firstElementChild as HTMLElement, isFavorite(currentLists(), shown[i].id));
  if (open && ui.detail.open) showDetail(open, openFrom);
});
window.addEventListener("resize", fitTable, { passive: true });
ui.refresh.addEventListener("click", () => void refresh());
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
  window.setTimeout(() => void syncLists(false), 300);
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
