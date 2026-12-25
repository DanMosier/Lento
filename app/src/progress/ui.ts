/**
 * The Progress screen: practice time, accuracy and trouble spots over time, from the practice logs in Drive and those
 * still waiting on this device. What each log says is kept on the device, so it opens at once and offline, and only
 * logs that are new or have changed are downloaded. Google's sign-in opens only from the Refresh button.
 */
import { $, store } from "../core/app";
import { auth, cache, library } from "../core/library/connection";
import { currentLists } from "../core/library/lists-store";
import { renamePiece } from "../core/library/renames";
import { mark, timed } from "../core/perf";
import { duration, logsHere, sendLogs } from "../core/practice-log";
import { drawChart, minuteScale } from "./charts";
import { addDays, buckets, byPiece, daysBetween, readLog, rowsOf, rulesChanged, totals, troubleSpots, within } from "./data";
import type { Bucket, DayLog, Row } from "./data";
import view from "./view.html?raw";
import "./progress.css";

$("view-progress").innerHTML = view;

const ui = {
  piece: $<HTMLSelectElement>("pg-piece"),
  refresh: $<HTMLButtonElement>("pg-refresh"),
  status: $("pg-status"),
  setup: $("pg-setup"),
  empty: $("pg-empty"),
  main: $("pg-main"),
  tiles: $("pg-tiles"),
  timeRead: $("pg-time-read"),
  time: $("pg-time"),
  accRead: $("pg-acc-read"),
  legend: $("pg-legend"),
  acc: $("pg-acc"),
  accNote: $("pg-acc-note"),
  numbers: $("pg-numbers"),
  spotsNote: $("pg-spots-note"),
  spots: $<HTMLOListElement>("pg-spots"),
  spotsMore: $<HTMLButtonElement>("pg-spots-more"),
  piecesBox: $("pg-pieces-box"),
  pieces: $<HTMLUListElement>("pg-pieces"),
  piecesMore: $<HTMLButtonElement>("pg-pieces-more"),
};
const ranges = [...document.querySelectorAll<HTMLButtonElement>(".pg-range button")];

let days = store.get<number>("progress.days") ?? 30; // 0: all of it
let piece = ""; // "" for all
let allSpots = false;
let allPieces = false;

// ---- the logs ----

const KEPT = "practice-progress"; // in the library's offline copies
const FORMAT = 1; // raise it when readLog finds something new: every log is then read again
interface Kept {
  format: number;
  library: string;
  files: Record<string, { at: string; log: DayLog | null }>;
}
let kept: Kept | null = null;
let rows: Row[] = [];

async function readKept(root: string): Promise<Kept> {
  try {
    const saved = await cache.get(KEPT);
    const k = saved && (JSON.parse(new TextDecoder().decode(saved.data)) as Kept);
    if (k && k.format === FORMAT && k.library === root) return k;
  } catch {
    /* not readable: start again */
  }
  return { format: FORMAT, library: root, files: {} };
}

function gather(): void {
  const here = logsHere().map(readLog);
  const logs = [...Object.values(kept?.files ?? {}).map((f) => f.log), ...here].filter((l): l is DayLog => !!l);
  const renamed = currentLists().renamed ?? [];
  rows = rowsOf(logs, (id) => renamePiece(renamed, id));
}

let syncing = false;

/** Reads the logs that are new or changed since last time. */
async function sync(): Promise<void> {
  const lib = library();
  if (!lib || !kept || syncing) return;
  syncing = true;
  ui.refresh.disabled = true;
  ui.status.textContent = "Looking for new practice logs…";
  const k = kept;
  let changed = false;
  try {
    const found = await lib.practiceLogs();
    const there = new Set(found.map((f) => f.id));
    for (const id of Object.keys(k.files)) if (!there.has(id)) changed = delete k.files[id];
    const todo = found.filter((f) => k.files[f.id]?.at !== (f.modifiedTime ?? ""));
    let done = 0;
    let failed = 0;
    const next = async (): Promise<void> => {
      for (let f = todo.pop(); f; f = todo.pop()) {
        try {
          k.files[f.id] = { at: f.modifiedTime ?? "", log: readLog(await lib.practiceLog(f.id)) };
          changed = true;
        } catch {
          failed++; // the next refresh tries it again
        }
        if (++done % 10 === 0) ui.status.textContent = `Reading practice logs: ${done} of ${total}…`;
      }
    };
    const total = todo.length;
    await Promise.all(Array.from({ length: 6 }, next));
    ui.status.textContent = failed ? `${failed} of ${total} new practice logs couldn't be read. Refresh to try again.` : "";
    void sendLogs(); // what this device still holds
  } catch (e) {
    ui.status.textContent = `Couldn't reach Google Drive, so this may not be the newest: ${(e as Error).message}`;
  } finally {
    syncing = false;
    ui.refresh.disabled = false;
  }
  if (!changed) return;
  await cache.put(KEPT, { data: new TextEncoder().encode(JSON.stringify(k)).buffer as ArrayBuffer });
  gather();
  draw();
}

export async function enterProgress(): Promise<void> {
  const lib = library();
  ui.setup.hidden = !!lib;
  ui.refresh.hidden = !lib;
  if (lib && kept?.library !== lib.rootId) kept = await readKept(lib.rootId);
  if (!lib) kept = null;
  gather();
  draw();
  mark("progress-shown");
  if (!lib || syncing) return;
  if (auth.signedIn) await sync();
  else ui.status.textContent = "Showing what this device has. Refresh signs in to Google Drive and gets the newest.";
}

// ---- words ----

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const short = (day: string): string => `${MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8))}`;
const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const isMonth = (b: Bucket): boolean => daysBetween(b.from, b.to) > 7;

function when(b: Bucket): string {
  if (b.from === b.to) return `${WEEKDAYS[new Date(`${b.from}T00:00:00Z`).getUTCDay()]}, ${short(b.from)}`;
  return isMonth(b) ? `${MONTHS[Number(b.from.slice(5, 7)) - 1]} ${b.from.slice(0, 4)}` : `${short(b.from)} to ${short(b.to)}`;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (text) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

// ---- drawing ----

function today(): string {
  const d = new Date();
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())).toISOString().slice(0, 10);
}

/** The rows and period chosen. */
function chosen(): { shown: Row[]; from: string; to: string } {
  const newest = rows.reduce((d, r) => (r.day > d ? r.day : d), today()); // a log from a time zone ahead of this one
  const from = days ? addDays(newest, 1 - days) : rows.reduce((d, r) => (r.day < d ? r.day : d), addDays(newest, -6));
  return { shown: within(rows, from, newest).filter((r) => !piece || r.key === piece), from, to: newest };
}

function fillPieces(from: string, to: string): void {
  const list = byPiece(within(rows, from, to));
  if (piece && !list.some((p) => p.key === piece)) {
    const gone = rows.filter((r) => r.key === piece).pop();
    if (gone) list.push({ ...byPiece([gone])[0] }); // chosen, but not practised in this period
    else piece = "";
  }
  list.sort((a, b) => a.title.localeCompare(b.title));
  ui.piece.replaceChildren(new Option("All pieces", ""), ...list.map((p) => new Option(p.title, p.key)));
  ui.piece.value = piece;
}

function draw(): void {
  void timed("progress-draw", () => {
    for (const b of ranges) b.setAttribute("aria-pressed", String(Number(b.dataset.days) === days));
    const { shown, from, to } = chosen();
    fillPieces(from, to);
    ui.main.hidden = !shown.length;
    ui.empty.hidden = !!shown.length;
    if (!shown.length) {
      ui.empty.textContent = rows.length
        ? "Nothing was practised in this period. Choose a longer one, or another piece."
        : "No practice logged yet. Once you've been on a piece in Practice for a minute, or checked a recording, it shows up here.";
      return;
    }
    drawTiles(shown, from);
    drawCharts(buckets(shown, from, to), shown);
    drawSpots(shown);
    drawPieces(shown);
  });
}

function drawTiles(shown: Row[], from: string): void {
  const t = totals(shown);
  const tile = (name: string, value: string, sub: string): HTMLElement => {
    const box = el("div");
    box.append(el("dt", name), el("dd", value), el("dd", sub, "pg-sub"));
    return box;
  };
  // compared with the period before only when the logs reach back that far
  const before = days ? addDays(from, -days) : "";
  const known = !!days && rows.some((r) => r.day <= before);
  const was = known ? totals(within(rows, before, addDays(from, -1)).filter((r) => !piece || r.key === piece)).secs : 0;
  const more = t.secs - was;
  ui.tiles.replaceChildren(
    tile("Practice time", duration(t.secs), known ? (Math.abs(more) < 60 ? `Same as the ${days} days before` : `${duration(Math.abs(more))} ${more > 0 ? "more" : "less"} than the ${days} days before`) : `${duration(t.sound)} of it playing or recording`),
    tile("Days practised", String(t.days), piece ? count(shown.length, "session") : count(t.pieces, "piece")),
    tile("Notes right", t.right === null ? "–" : `${t.right}%`, t.takes ? `In ${count(t.takes, "checked recording")}` : "No recordings checked"),
    tile("Notes in tune", t.tuned === null ? "–" : `${t.tuned}%`, t.takes ? "By pitch alone" : "No recordings checked"),
  );
}

let lastCharts: (() => void) | null = null;

function drawCharts(bs: Bucket[], shown: Row[]): void {
  const each = bs[0].from === bs[0].to ? "day" : isMonth(bs[0]) ? "month" : "week";
  const label = (b: Bucket): string => (each === "month" ? MONTHS[Number(b.from.slice(5, 7)) - 1] : short(b.from));
  const { max, step } = minuteScale(Math.max(...bs.map((b) => b.secs)) / 60);
  const timeText = (b: Bucket): string => `${when(b)}: ${b.secs ? `${duration(b.secs)}${piece ? "" : ` on ${count(b.pieces, "piece")}`}` : "no practice"}`;
  const accText = (b: Bucket): string => `${when(b)}: ${b.right === null ? "nothing checked" : `${b.right}% right${b.tuned === null ? "" : `, ${b.tuned}% in tune`}, ${count(b.takes, "check")}`}`;
  const timeRest = `Per ${each}. Tap a bar for its numbers.`;
  const checked = bs.some((b) => b.right !== null);
  const accRest = checked ? `Per ${each}. Tap a point for its numbers.` : "";
  ui.timeRead.textContent = timeRest;
  ui.accRead.textContent = accRest;
  ui.legend.hidden = ui.acc.hidden = !checked;
  ui.accNote.textContent = !checked
    ? "Nothing was checked in this period. Record yourself in Practice, or use the speed trainer, to see your accuracy here."
    : [
        "Right means in tune or slightly off, and on time. In tune looks at pitch alone, more strictly.",
        piece ? "" : "This mixes everything you checked, easy and hard. Choose a piece to see how it is coming along.",
        rulesChanged(shown) ? "Your Pitch, Timing or tuning settings changed during this period, which moves these numbers too." : "",
      ].filter(Boolean).join(" ");
  lastCharts = () => {
    drawChart(ui.time, bs.map((b) => ({ label: label(b), values: [b.secs / 60] })), {
      kind: "bars", name: `Practice time per ${each}. Use the left and right arrow keys to read it.`, classes: ["pg-time"], max, step,
      tick: (v) => (max > 90 ? `${+(v / 60).toFixed(1)} h` : `${v} min`),
      pick: (i) => (ui.timeRead.textContent = i === null ? timeRest : timeText(bs[i])),
    });
    if (!checked) return;
    drawChart(ui.acc, bs.map((b) => ({ label: label(b), values: [b.right, b.tuned] })), {
      kind: "lines", name: `Percent of notes right and in tune per ${each}. Use the left and right arrow keys to read it.`, classes: ["pg-right", "pg-tuned"], ends: ["Right", "In tune"], max: 100, step: 25,
      tick: (v) => `${v}%`,
      pick: (i) => (ui.accRead.textContent = i === null ? accRest : accText(bs[i])),
    });
  };
  lastCharts();
  ui.numbers.replaceChildren(
    ...bs.filter((b) => b.secs).reverse().map((b) => {
      const tr = el("tr");
      tr.append(el("td", when(b)), el("td", duration(b.secs)), el("td", b.right === null ? "–" : `${b.right}%`), el("td", b.tuned === null ? "–" : `${b.tuned}%`));
      return tr;
    }),
  );
}

function more(button: HTMLButtonElement, total: number, few: number, all: boolean): void {
  button.hidden = total <= few;
  button.textContent = all ? "Show fewer" : `Show all ${total}`;
}

const FEW = 6;
const MOST = 60;

function drawSpots(shown: Row[]): void {
  const spots = troubleSpots(shown).slice(0, MOST);
  ui.spotsNote.textContent = spots.length
    ? "The measures with the most notes to fix, worst first, going by the last 10 checks of each."
    : totals(shown).takes ? "No notes needed attention in the recordings you checked." : "Check a recording in Practice to see which measures need work.";
  ui.spots.replaceChildren(
    ...spots.slice(0, allSpots ? MOST : FEW).map((s) => {
      const li = el("li");
      const name = el("strong", `Measure ${s.bar}`);
      if (!piece) name.append(el("span", ` · ${s.title}`, "pg-where"));
      const notes = s.notes.slice(0, 4).map((n) => `${n.note} ${n.what}${n.times > 1 ? ` (${n.times} times)` : ""}`).join(", ");
      const rest = s.notes.length - 4;
      li.append(name, el("span", `${s.hits} of ${count(s.checks, "check")}`), el("p", `${s.clean ? "Clean the last time. Before that: " : ""}${notes}${rest > 0 ? `, and ${rest} more` : ""}`));
      return li;
    }),
  );
  more(ui.spotsMore, spots.length, FEW, allSpots);
}

function drawPieces(shown: Row[]): void {
  ui.piecesBox.hidden = !!piece;
  if (piece) return;
  const list = byPiece(shown);
  ui.pieces.replaceChildren(
    ...list.slice(0, allPieces ? undefined : FEW).map((p) => {
      const li = el("li");
      const b = el("button");
      b.type = "button";
      const right = p.newest === null ? "" : p.takes > 1 ? `, ${p.first}% right in the first check and ${p.newest}% in the newest` : `, ${p.newest}% right`;
      b.append(el("strong", p.title), el("span", duration(p.secs)), el("small", `${count(p.days, "day")}, last on ${short(p.last)}${right}`));
      b.addEventListener("click", () => {
        choose(p.key);
        window.scrollTo(0, 0);
        ui.piece.focus({ preventScroll: true });
      });
      li.append(b);
      return li;
    }),
  );
  more(ui.piecesMore, list.length, FEW, allPieces);
}

function choose(key: string): void {
  piece = key;
  allSpots = false;
  draw();
}

for (const b of ranges)
  b.addEventListener("click", () => {
    days = Number(b.dataset.days);
    store.set("progress.days", days);
    draw();
  });
ui.piece.addEventListener("change", () => choose(ui.piece.value));
ui.refresh.addEventListener("click", () => void sync());
ui.spotsMore.addEventListener("click", () => {
  allSpots = !allSpots;
  draw();
});
ui.piecesMore.addEventListener("click", () => {
  allPieces = !allPieces;
  draw();
});

// the charts are drawn at their own width: draw them again when it changes (the phone turned, a window resized)
let width = 0;
new ResizeObserver(() => {
  const w = ui.time.clientWidth;
  if (!w || w === width) return;
  if (width) lastCharts?.();
  width = w;
}).observe(ui.time);
