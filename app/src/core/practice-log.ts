/**
 * The practice log: what was practised, for how long, and how it went. One Markdown file per piece and day, in a
 * "Practice log" folder inside the piece's own folder in Drive (a score that isn't in the library goes in the library's
 * own "Practice log" folder), so that it can be read later beside a practice plan.
 *
 * The practice screens say what is open (`logPractice`) and what happens (`logWriter`); one session runs at a time and
 * carries on when the same piece moves to another practice screen. Everything is kept on this device at once and goes
 * to Drive a little later, only while already signed in (Google's window never opens by itself): what couldn't be sent
 * waits for the next time a practice screen is used online.
 */
import { store } from "./app";
import { auth, library } from "./library/connection";
import { currentLists } from "./library/lists-store";
import { renamePiece } from "./library/renames";

const TICK_MS = 2000;
const MAX_STEP_MS = 15_000; // a longer gap between ticks means the device slept: not practice
const IDLE_MS = 20 * 60_000; // no touch and no sound for this long: probably not practising any more
const RESUME_MS = 30 * 60_000; // the same piece again within this time carries the session on
const SEND_EVERY_MS = 5 * 60_000;
const MIN_SECS = 60; // a shorter look at a piece, with nothing checked, isn't logged
const MAX_KEPT = 200; // sessions kept on a device that never reaches Drive
const KEY = "practice-log:";

export interface LoggedPiece {
  id: string | null; // its folder in the library, if it has one
  title: string;
  file: string;
}

/** What is sounding or listening right now. */
export interface Playing {
  how: string; // "playback", "recording", "wait mode"...
  range: string; // what was chosen to play: a new choice is a new line in the log
  bar: number; // where it is now
  name: string; // that measure's number in the score
  pct: number | null; // speed, percent of written; null when the player sets it
  bpm: number | null;
}

interface Played extends Omit<Playing, "range" | "bar" | "name"> {
  lo: [number, string]; // first and last measure reached
  hi: [number, string];
  secs: number;
}

interface Entry {
  id: string;
  at: number;
  head: string;
  lines: string[];
}

export interface Session {
  id: string; // starts with the UTC start time, so ids sort by time
  piece: LoggedPiece;
  start: number;
  end: number;
  secs: number; // on screen and in use
  sound: number; // of those, seconds playing, recording or listening
  screens: string[];
  played: Record<string, Played>;
  entries: Entry[];
  rev: number; // goes up with each change
  sent: number; // the rev Drive has
}

export interface LogScreen {
  name: string;
  piece: LoggedPiece;
  playing: () => Playing | null;
  say: (text: string) => void; // a line about the log, for the screen's settings
}

/** Adds to one session, even if another piece is open by then. */
export interface LogWriter {
  /** Adds an entry, or replaces the one with this id (the same take checked again). */
  entry(id: string, head: string, lines: string[]): void;
  /** Adds lines to an entry, making it if needed. */
  add(id: string, head: string, lines: string[]): void;
}

// ---- the file: pure functions ----

const two = (n: number): string => String(n).padStart(2, "0");
const day = (t: number): string => {
  const d = new Date(t);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
const clock = (t: number): string => {
  const d = new Date(t);
  return `${d.getHours() % 12 || 12}:${two(d.getMinutes())} ${d.getHours() < 12 ? "AM" : "PM"}`;
};
const flat = (s: string): string => s.replace(/\s+/g, " ").trim();

export function duration(secs: number): string {
  if (secs < 60) return `${Math.round(secs)} s`;
  const m = Math.round(secs / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** "Measure 3", or "Measures 3 to 8". */
export const measuresText = (from: string, to: string): string => (from === to ? `Measure ${from}` : `Measures ${from} to ${to}`);

export const worthLogging = (s: Session): boolean => s.secs >= MIN_SECS || s.entries.length > 0;

/** "Practice log 2026-12-24.md"; outside a piece's folder the title is needed too. */
export function logName(s: Session, inPiece = !!s.piece.id): string {
  const title = flat(s.piece.title.replace(/[\\/:*?"<>|]/g, " ")).slice(0, 80);
  return `Practice log ${day(s.start)}${inPiece ? "" : ` - ${title}`}.md`;
}

function playedLine(p: Played): string {
  const speed = p.pct === null ? "" : ` at ${p.pct}% speed${p.bpm ? ` (${p.bpm} bpm)` : ""}`;
  return `- ${measuresText(p.lo[1], p.hi[1])}${speed}, ${p.how}: ${duration(p.secs)}`;
}

/** One session, as it stands in the file. The first line is how the app finds it again. */
export function sessionText(s: Session): string {
  const out = [
    `<!-- lento-session ${s.id} seconds=${Math.round(s.secs)} -->`,
    `## ${clock(s.start)} to ${clock(s.end)}: ${duration(s.secs)}`,
    "",
    `- Time on this piece: ${duration(s.secs)}, of which ${duration(s.sound)} playing along, recording or listening`,
    `- Screen: ${s.screens.join(", ")}`,
  ];
  const played = Object.values(s.played).filter((p) => p.secs >= 5);
  if (played.length) out.push("", "### What was played", "", ...played.map(playedLine));
  for (const e of s.entries) out.push("", `### ${clock(e.at)}, ${flat(e.head)}`, "", ...e.lines);
  return out.join("\n");
}

/** The day's file with this session added, or replaced if it is already there. Other sessions are left as they are. */
export function mergeLog(old: string, s: Session): string {
  const [top, ...blocks] = old.split(/^(?=<!-- lento-session )/m);
  const id = (b: string): string => b.split(" ", 3)[2] ?? "";
  const all = [...blocks.map((b) => b.trimEnd()).filter((b) => id(b) !== s.id), sessionText(s)].sort((a, b) => (id(a) < id(b) ? -1 : 1));
  const secs = all.reduce((n, b) => n + Number(/^<!-- lento-session \S+ seconds=(\d+)/.exec(b)?.[1] ?? 0), 0);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const head = [
    `# Practice log: ${flat(s.piece.title)}`,
    "",
    `- Date: ${day(s.start)}${zone ? ` (times in ${zone})` : ""}`,
    `- Total practice time: ${duration(secs)} in ${all.length} session${all.length > 1 ? "s" : ""}`,
    `- Piece: ${s.piece.id ?? "not in the library"}`,
    `- Score: ${flat(s.piece.file)}`,
  ];
  const foreign = old.trim() && !blocks.length ? [top.trim()] : []; // not one of ours: keep what it says
  return `${[head.join("\n"), ...all, ...foreign].join("\n\n")}\n`;
}

/** What a check of a recording found, in the terms every practice screen's report uses. */
export interface TakeResult {
  right: { percent: number; good: number; graded: number };
  summary: { inTunePercent: number | null; tempo: string | null; pitch: string; thresholds: string; timing: string; scoreCheck: string | null; doubleStops: string | null };
  warnings: string[];
  spots: { fromMeasure: string; toMeasure: string; notes: string[]; loopBpm: number | null }[];
  issues: string[];
  dynamics?: string[]; // what the take's loudness said about the written dynamics
}
const MAX_ISSUES = 60;

export function takeLines(t: TakeResult): string[] {
  const s = t.summary;
  const out = t.right.graded ? [`- Correct: ${t.right.percent}% (${t.right.good} of ${t.right.graded} notes in tune or slightly off, and on time)`] : ["- Correct: no notes could be checked"];
  if (s.inTunePercent !== null) out.push(`- In tune: ${s.inTunePercent}%`);
  for (const [name, text] of [["Tempo", s.tempo], ["Pitch", s.pitch], ["Timing", s.timing], ["Check the score", s.scoreCheck], ["Double stops", s.doubleStops], ["Judged by", s.thresholds]]) if (text) out.push(`- ${name}: ${text}`);
  for (const w of t.warnings) out.push(`- Note: ${w}`);
  if (t.spots.length) out.push("", "Spots to practise:", "");
  t.spots.forEach((p, i) => {
    out.push(`${i + 1}. ${measuresText(p.fromMeasure, p.toMeasure)}: ${p.notes.slice(0, 5).join("; ")}${p.loopBpm ? ` (suggested loop: ${p.loopBpm} bpm)` : ""}`);
  });
  if (t.dynamics?.length) out.push("", "Dynamics:", "", ...t.dynamics.map((x) => `- ${x}`));
  if (t.issues.length) out.push("", "Notes that need attention:", "", ...t.issues.slice(0, MAX_ISSUES).map((x) => `- ${x}`));
  if (t.issues.length > MAX_ISSUES) out.push(`- and ${t.issues.length - MAX_ISSUES} more`);
  return out;
}

/** Someone's words (an AI answer), quoted so that its own headings can't be taken for the log's. */
export const quoted = (text: string): string[] => text.trim().split("\n").map((l) => `> ${l}`.trimEnd());

// ---- the running session ----

let screen: LogScreen | null = null;
let now: Session | null = null;
let lastTick = 0;
let lastTouch = 0;
let lastSave = 0;
let lastSend = 0;
let timer = 0;
let sendTimer = 0;
let said = "";

/** A quick look at a piece leaves nothing behind. */
function save(s: Session): void {
  if (worthLogging(s)) store.set(KEY + s.id, s);
}

function kept(): Session[] {
  const out: Session[] = [];
  try {
    for (const k of Object.keys(localStorage)) {
      const s = k.startsWith(`lento.${KEY}`) ? store.get<Session>(k.slice("lento.".length)) : null;
      if (s) out.push(s.id === now?.id ? now : s);
    }
  } catch {
    /* storage blocked */
  }
  if (now?.rev && !out.includes(now)) out.push(now); // not saved yet, or storage is full
  return out.sort((a, b) => (a.id < b.id ? -1 : 1));
}

function forget(s: Session): void {
  try {
    localStorage.removeItem(`lento.${KEY}${s.id}`);
  } catch {
    /* storage blocked */
  }
}

/** The sessions this device still holds, as log files: what the Progress screen adds to those in Drive. */
export const logsHere = (): string[] => kept().filter(worthLogging).map((s) => mergeLog("", { ...s, piece: { ...s.piece, id: s.piece.id && renamePiece(currentLists().renamed ?? [], s.piece.id) } }));

const samePiece = (a: LoggedPiece, b: LoggedPiece): boolean => (a.id || b.id ? a.id === b.id : a.file === b.file);

function sessionFor(piece: LoggedPiece): Session {
  const t = Date.now();
  const last = kept().filter((s) => samePiece(s.piece, piece) && t - s.end < RESUME_MS).pop();
  if (last) return last;
  return { id: `${new Date(t).toISOString()}-${Math.random().toString(36).slice(2, 6)}`, piece, start: t, end: t, secs: 0, sound: 0, screens: [], played: {}, entries: [], rev: 0, sent: 0 };
}

/** Starts (or carries on) logging this piece. Call it when a score opens and when the user comes back to the screen. */
export function logPractice(s: LogScreen): void {
  if (now && !samePiece(now.piece, s.piece)) void sendLogs();
  screen = s;
  now = sessionFor(s.piece);
  if (!now.screens.includes(s.name)) now.screens.push(s.name);
  lastTick = lastTouch = Date.now();
  said = "";
  clearInterval(timer);
  timer = window.setInterval(tick, TICK_MS);
  say();
  sendSoon();
}

/** Stops the clock: the user left the screen or closed the score. `name`: only if that screen is the one logging. */
export function pauseLog(name: string): void {
  if (screen?.name !== name) return;
  tick();
  clearInterval(timer);
  screen = null;
  if (now?.rev) save(now);
  void sendLogs();
}

function tick(): void {
  if (!screen || !now) return;
  const t = Date.now();
  const step = Math.min(t - lastTick, MAX_STEP_MS) / 1000;
  lastTick = t;
  const p = screen.playing();
  if (p) lastTouch = t;
  else if (document.hidden || t - lastTouch > IDLE_MS) return;
  if (t - now.end > RESUME_MS) {
    // left open for a while, and in use again: a new session
    save(now);
    now = { ...sessionFor(screen.piece), screens: [screen.name] };
  }
  now.end = t;
  now.secs += step;
  now.rev++;
  if (p) {
    now.sound += step;
    const { range, bar, name, ...what } = p;
    const line = (now.played[`${p.how}|${range}|${p.pct}`] ??= { ...what, lo: [bar, name], hi: [bar, name], secs: 0 });
    line.secs += step;
    if (bar < line.lo[0]) line.lo = [bar, name];
    if (bar > line.hi[0]) line.hi = [bar, name];
  }
  if (t - lastSave > MAX_STEP_MS) {
    lastSave = t;
    save(now);
  }
  if (t - lastSend > SEND_EVERY_MS) void sendLogs();
  say();
}

/** For adding to the session that is running now (or does nothing, with none). */
export function logWriter(): LogWriter {
  const s = now;
  const put = (id: string, head: string, change: (e: Entry) => void): void => {
    if (!s) return;
    let e = s.entries.find((x) => x.id === id);
    if (!e) s.entries.push((e = { id, at: Date.now(), head, lines: [] }));
    e.head = head;
    change(e);
    s.rev++;
    save(s);
    sendSoon();
  };
  return {
    entry: (id, head, lines) => put(id, head, (e) => (e.lines = lines)),
    add: (id, head, lines) => put(id, head, (e) => e.lines.push(...lines)),
  };
}

function say(): void {
  if (!screen || !now) return;
  let text = "The practice log starts once you've been on this piece for a minute, or checked a recording.";
  if (worthLogging(now)) {
    const where = !library()
      ? "Kept on this device until a library is connected in Settings."
      : now.sent
        ? `Saved in Google Drive, in ${now.piece.id ? "this piece's" : "the library's"} “Practice log” folder.`
        : auth.signedIn
          ? "Goes to Google Drive in a moment."
          : "Goes to Google Drive the next time you practise while signed in to the library.";
    text = `Practice log: ${duration(now.secs)} on this piece. ${where}`;
  }
  if (text !== said) screen.say((said = text));
}

// ---- to Drive ----

function sendSoon(): void {
  clearTimeout(sendTimer);
  sendTimer = window.setTimeout(() => void sendLogs(), 3000);
}

let sending: Promise<void> = Promise.resolve();

/** Sends what Drive doesn't have yet, oldest first, and drops finished sessions from this device once they're there. */
export function sendLogs(): Promise<void> {
  lastSend = Date.now();
  sending = sending.then(sendNow).catch(() => undefined); // offline: the next one tries again
  return sending;
}

async function sendNow(): Promise<void> {
  const lib = library();
  const all = kept();
  const done = (s: Session): boolean => s !== now && Date.now() - s.end > RESUME_MS;
  for (const s of all) if (done(s) && (s.sent === s.rev || !worthLogging(s))) forget(s);
  for (const s of all.slice(0, -MAX_KEPT)) forget(s);
  if (!lib || !auth.signedIn) return;
  for (const s of all) {
    if (s.sent === s.rev || !worthLogging(s)) continue;
    const rev = s.rev;
    const id = s.piece.id && renamePiece(currentLists().renamed ?? [], s.piece.id);
    const piece = { ...s, piece: { ...s.piece, id } };
    try {
      await lib.writeLog(id, (inPiece) => logName(piece, inPiece), (old) => mergeLog(old, piece));
    } catch {
      if (!auth.signedIn || !navigator.onLine) return;
      continue; // one that can't be written doesn't hold up the others
    }
    s.sent = rev;
    if (done(s) && s.rev === rev) forget(s);
    else save(s);
  }
  say();
}

if (typeof document !== "undefined") {
  const touched = (): void => void (lastTouch = Date.now());
  for (const ev of ["pointerdown", "keydown", "wheel"]) document.addEventListener(ev, touched, { passive: true, capture: true });
  document.addEventListener("visibilitychange", () => {
    if (!screen || !now) return;
    if (!document.hidden) return touched();
    if (now.rev) save(now);
    void sendLogs(); // the phone may close the app from here on
  });
  window.addEventListener("pagehide", () => now?.rev && save(now));
}
