/**
 * Which computer runs the jobs this app can't do itself (converting PDFs, filing scores, rebuilding library.json),
 * and what every feature needs. The PC side is the watcher (`lento-library watch`); it reports itself in
 * requests/_status.json, and this turns that into one plain sentence. No Drive calls here: callers fetch the status.
 */
import { store } from "./app";
import { PC_OFF_AFTER_MS, pcSeen, type HomrLearning, type LaneName, type PcStatus } from "./library/model";

/** "just now", "12 min ago", "3 h ago", or the date. */
export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (!Number.isFinite(s)) return "at an unknown time";
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

/** "4 s ago" for the live heartbeat line, counting up every second; ago() past a minute and a half. */
export function secondsAgo(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (!Number.isFinite(s)) return "at an unknown time";
  return s < 90 ? `${s} s ago` : ago(iso, now);
}

/** What the watcher says while there's nothing to do; it renews its heartbeat every `beat_s` (10) seconds. */
export const READY = "Ready, waiting for work";

/** late: not heard from for a few minutes, most likely because Google Drive on the PC is behind on uploading. */
export type PcState = "none" | "on" | "busy" | "late" | "off";

const CLEF_NAMES: Record<string, string> = { C4: "tenor", C3: "alto", F4: "bass", G2: "treble", C1: "soprano" };
const clefName = (c: string): string => CLEF_NAMES[c] ?? c;

/** A fix's id in words: "clef:cello:C3>C4" is "cello tenor clefs read as alto". */
export function fixLabel(id: string): string {
  if (id === "merge_bars") return "dashed lines read as barlines";
  const m = /^clef:([^:]+):([A-Z]\d)>([A-Z]\d)$/.exec(id);
  return m ? `${m[1]} ${clefName(m[3])} clefs read as ${clefName(m[2])}` : id;
}

/** What homr has learned from your corrections, for Settings > PDF conversion engines. Empty before there is any. */
export function learningSummary(l: HomrLearning | undefined): string {
  if (!l || !l.scores) return "";
  const parts = [`From ${l.scores} homr reading${l.scores === 1 ? "" : "s"} you corrected or approved` +
    (l.per_100_bars != null ? `: about ${l.per_100_bars} mistakes per 100 bars.` : ".")];
  if (l.top.length) parts.push(`Most common: ${l.top.slice(0, 3).map((t) => `${t.label} (${t.count})`).join(", ")}.`);
  if (l.fixes_on.length) parts.push(`Fixed automatically in new conversions: ${l.fixes_on.map(fixLabel).join("; ")}.`);
  parts.push(`Retraining homr on your scores: ${l.staves} of about ${l.worth_from} staff lines collected.`);
  return parts.join(" ");
}

/**
 * One sentence about the PC for Settings, its state for colouring, and while it's on, `beat`: the live heartbeat line
 * ("Ready, waiting for work · last check 4 s ago"), redrawn every second while Settings is open.
 */
export function pcSummary(s: PcStatus | null, now = Date.now()): { state: PcState; name: string; text: string; beat?: string } {
  if (!s) return { state: "none", name: "", text: "No PC has connected to this library yet. Features marked “Your PC” wait until one does." };
  const name = s.pc || "Your PC";
  const seen = pcSeen(s, now);
  if (seen === "off") return { state: "off", name, text: `${name} is off or its watcher isn't running (last seen ${ago(s.heartbeat, now)}). PC jobs wait until it's back.` };
  if (seen === "late")
    return {
      state: "late",
      name,
      text: `Haven't heard from ${name} for ${ago(s.heartbeat, now).replace(" ago", "")}. It's most likely still on and Google Drive on it is behind on uploading: jobs you send still go through. It counts as off after ${Math.round(PC_OFF_AFTER_MS / 60_000)} min without a word.`,
      beat: `Waiting for Google Drive · last heartbeat ${secondsAgo(s.heartbeat, now)}`,
    };
  const also = s.updating ? ` Now ${s.updating}.` : "";
  const busy = s.state === "converting" || s.state === "exporting" || s.state === "checking";
  const doing = s.state === "converting" ? "converting PDFs" : s.state === "exporting" ? "exporting MuseScore files" : "checking earlier conversions";
  if (busy) return { state: "busy", name, text: `${name} is on and ${doing}.${also}`, beat: `Working · last heartbeat ${secondsAgo(s.heartbeat, now)}` };
  if (s.state !== "idle") return { state: "busy", name, text: `${name} is on and working${s.current ? `: ${s.current}` : ""}.${also}`, beat: `Working · last heartbeat ${secondsAgo(s.heartbeat, now)}` };
  return {
    state: "on",
    name,
    text: s.updating ? `${name} is on and ${s.updating}.` : `${name} is on and watching. New jobs start within ${Math.round(s.interval_s || 30)} s.`,
    beat: `${READY} · last check ${secondsAgo(s.heartbeat, now)}`,
  };
}

/** The last status seen on this device, so Settings can show it at once (and offline) before checking again. */
export const lastPc = {
  get: (): { status: PcStatus | null; at: string } | null => store.get("pc.last"),
  save: (status: PcStatus | null): void => store.set("pc.last", { status, at: new Date().toISOString() }),
};

/** Where each feature runs: shown in Settings, and the same words as the tags on the home screen. */
export type Where = "device" | "drive" | "pc" | "internet";
export const WHERE_LABEL: Record<Where, string> = { device: "This device", drive: "Google Drive", pc: "Your PC", internet: "Internet" };

export interface FeatureWhere {
  name: string;
  needs: Where[];
  text: string;
}

export const FEATURES: FeatureWhere[] = [
  { name: "Practice", needs: ["device"], text: "Playback, slow-down, recording and note-by-note feedback all run in this browser. Open any MusicXML file; no account or PC needed. Scores from the Library need Google Drive, “Ask Claude about this take” needs the internet and your API key, and a saved default tempo reaches the library file once your PC files it." },
  { name: "Tuner", needs: ["device"], text: "Runs entirely in this browser." },
  { name: "Exercises", needs: ["device"], text: "Scales, arpeggios and Galamian days are made in this browser." },
  { name: "Library", needs: ["drive"], text: "Browsing and opening scores needs only Google Drive. Your PC keeps the list (library.json) up to date. New PDFs come in through Import." },
  { name: "Import", needs: ["drive", "pc"], text: "Choosing, reviewing, splitting and queueing happen here. Filing new PDFs, grading and cleaning scans, checking details online and the conversion itself (homr needs an NVIDIA graphics card) run on your PC. Reconvert and saved fixes also go through the PC." },
  { name: "Batch import data", needs: ["drive", "pc"], text: "Settings asks your PC to look many pieces up online (IMSLP, else MusicBrainz) and shows what it found. Your PC does the lookups while it's on; nothing is written until you take a piece with Use and Save." },
  { name: "AI feedback", needs: ["internet"], text: "Sends a take's report to Claude with your own API key. No PC needed." },
];

/** One line of the PC watcher's log, ready to show. `time` is the PC's local time the line was written, if stamped. */
export interface LogLine {
  time: string;
  text: string;
  problem: boolean;
  /** The lane that wrote it ("Conversions", "Importing"...), from its "[Conversions] " tag; "" for the launcher's own
   * lines and for logs from before the lanes. The tag is taken off `text`. */
  lane: string;
}

export const LOG_LINES = 200;

const STAMP = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) {2}(.*)$/;
// words that mean something went wrong; "0 failed" in a summary doesn't count
const PROBLEM = /\b(error|errors|failed|failure|couldn't|can't|cannot|traceback|exception|warning|not found|denied)\b/i;
const FINE = /\b0 (failed|errors?)\b/gi;

/**
 * The last `max` lines of the watcher's log, oldest first, each split into its time and message and marked when it
 * reports a problem. Lines of a Python error (indented, after "Traceback") count as part of that problem.
 * `cut` means the text starts part-way into the file, so its first line is dropped as possibly partial.
 */
export function logTail(text: string, max = LOG_LINES, cut = false): LogLine[] {
  let rows = text.split(/\r?\n/);
  if (cut) rows = rows.slice(1);
  while (rows.length && !rows[rows.length - 1].trim()) rows.pop();
  rows = rows.slice(-max);
  let inTrace = false;
  return rows.map((row) => {
    const m = STAMP.exec(row);
    const msg = m ? m[2] : row;
    let problem = PROBLEM.test(msg.replace(FINE, ""));
    if (/^Traceback\b/.test(msg)) inTrace = true;
    else if (inTrace) {
      problem = true;
      if (!/^\s/.test(msg)) inTrace = false; // the unindented last line names the error
    }
    const tag = LANE_TAG.exec(msg);
    return { time: m ? m[1] : "", text: tag ? tag[2] : msg, problem, lane: tag ? tag[1] : "" };
  });
}

/** The lanes in the order Settings shows them, with the tag their log lines carry (lento_library/lanes.py LABELS). */
export const LANES: [LaneName, string][] = [["convert", "Conversions"], ["import", "Importing"], ["edit", "Editing data"], ["housekeeping", "Housekeeping"]];
const LANE_TAG = new RegExp(`^\\[(${LANES.map(([, l]) => l).join("|")})\\] (.*)$`);

export interface LaneLine {
  name: LaneName;
  label: string;
  /** What the lane is doing, in a sentence ("Ready." when it waits for work). */
  what: string;
  /** "busy", "idle", "held", "stalled" or "off", for its dot. */
  state: "busy" | "idle" | "held" | "stalled" | "off";
}

/** One line per lane for "What your PC is doing", from a lanes-mode status; empty for an older one-process watcher. */
export function pcLanes(s: PcStatus | null, now = Date.now()): LaneLine[] {
  if (!s?.lanes || pcSeen(s, now) === "off") return [];
  return LANES.map(([name, label]) => {
    const lane = s.lanes?.[name];
    if (!lane || !lane.running) return { name, label, what: lane?.state === "starting" ? "Starting." : "Not running: the watcher starts it again by itself.", state: "off" };
    if (lane.held) return { name, label, what: "Waiting while Readable names or Start fresh runs on its own.", state: "held" };
    const one: PcStatus = {
      ...s, ...lane, current: lane.current ?? null, heartbeat: s.heartbeat,
      queue: [], waiting: undefined, background: undefined, lanes: undefined, job: lane.job, updating: lane.updating,
      progress: lane.progress, checked: lane.checked, current_files: lane.current_files, batch: lane.batch, page: lane.page,
    };
    const a = pcActivity(one, now);
    const busy = lane.state !== "idle" || !!lane.job || !!lane.updating;
    if (!a || !busy) return { name, label, what: "Ready.", state: "idle" };
    return { name, label, what: a.now, state: a.stalled ? "stalled" : "busy" };
  });
}

/** The background jobs and request kinds in words, for "What your PC is doing". Unknown ones show as they are. */
const JOBS: Record<string, string> = {
  lookup: "Looking up new downloads online", details: "Checking piece details online", scan_check: "Grading scans",
  split_auto: "Looking for PDFs to split", clean: "Cleaning scans", headers: "Updating score headers",
  pdfs: "Making PDFs from MusicXML", learn: "Learning from your corrections", split_scan: "Finding PDFs to split",
  batch_details: "Batch import data",
};
const KINDS: Record<string, [string, string]> = {
  convert: ["PDF to convert", "PDFs to convert"], original: ["move or delete", "moves and deletes"],
  details: ["detail edit", "detail edits"], details_batch: ["batch lookup request", "batch lookup requests"],
  organize: ["filing request", "filing requests"], rename: ["rename request", "rename requests"],
  reset: ["Start fresh", "Start fresh requests"], split_scan: ["split scan request", "split scan requests"],
  strays: ["stray-piece request", "stray-piece requests"], flat_retry: ["Flat retry", "Flat retries"],
};
const kind = (k: string, n: number): string => `${n.toLocaleString()} ${KINDS[k]?.[n === 1 ? 0 : 1] ?? k}`;
const pdfName = (stem: string): string => stem.replace(/\.pdf$/i, "").replaceAll("__", " · ");
const clock = (iso: string): string => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** No real step forward for this long while working: say it may be stuck. A homr page can take minutes. */
export const STALL_MS = 10 * 60_000;
export const STALL_CONVERTING_MS = 20 * 60_000;

export interface PcActivity {
  /** What it is doing now, when it started and when it last moved; empty while waiting for work. */
  now: string;
  /** Done of total, for a progress bar. */
  bar?: [number, number];
  /** Set when it is working but hasn't moved for STALL_MS (heartbeats alone don't count). */
  stalled?: string;
  /** "12 PDFs to convert, 1,050 moves and deletes" and the next few names. */
  waiting: string;
  next: string;
  /** "Making PDFs from MusicXML: 340 left · Grading scans: 12 left", or all caught up. */
  background: string;
}

/**
 * "What your PC is doing" in Settings > Your PC: the job now with its start, progress and last step, a hint when it
 * looks stuck, the requests waiting and what the background jobs have left. Minute-level times only, so the box,
 * redrawn every second with the heartbeat, changes at most once a minute. Older watchers send less: it shows what's there.
 */
export function pcActivity(s: PcStatus | null, now = Date.now()): PcActivity | null {
  if (!s || pcSeen(s, now) === "off") return null;
  const working = s.state !== "idle" || !!s.job;
  let what = "";
  let bar: [number, number] | undefined;
  if (s.state === "converting") {
    const files = s.current_files ?? (s.current ? s.current.split(", ") : []);
    what = files.length ? `Converting ${files.map(pdfName).join(", ")}` : "Finishing a conversion batch";
    if (s.page && files.includes(s.page.pdf)) what += ` (page ${s.page.page} of ${s.page.pages || "?"})`;
    if (s.batch?.total) {
      what += `. PDF ${Math.min(s.batch.done + 1, s.batch.total)} of ${s.batch.total} in this batch`;
      bar = [s.batch.done, s.batch.total];
    }
  } else if (s.state === "checking" && s.checked) {
    what = `Checking earlier conversions: ${s.checked[0]} of ${s.checked[1]}`;
    bar = s.checked;
  } else if (s.state !== "idle") {
    what = s.current ? s.current[0].toUpperCase() + s.current.slice(1) : `Busy (${s.state})`;
  } else if (s.job) what = JOBS[s.job.name] ?? s.job.name;
  if (s.progress?.total) {
    what += `: ${s.progress.done.toLocaleString()} of ${s.progress.total.toLocaleString()}`;
    bar = [s.progress.done, s.progress.total];
  }
  if (s.updating) what = what ? `${what}. Also ${s.updating}` : s.updating[0].toUpperCase() + s.updating.slice(1);
  const since = s.state === "idle" && s.job ? s.job.started : s.since ?? s.started;
  if (what && since) what += `. Started ${clock(since)} (${ago(since, now).replace("just now", "under a minute ago")})`;
  if (what && s.progress_at) what += `, last step ${ago(s.progress_at, now)}`;
  if (what) what += ".";
  let stalled: string | undefined;
  const quiet = s.progress_at ? now - Date.parse(s.progress_at) : 0;
  if (working && pcSeen(s, now) === "on" && quiet > (s.state === "converting" ? STALL_CONVERTING_MS : STALL_MS))
    stalled = `No progress for ${ago(s.progress_at!, now).replace(" ago", "")}, though the PC still checks in. It may be stuck: Restart PC watcher starts it afresh (anything waiting stays queued).`;
  const counts = Object.entries(s.waiting?.counts ?? {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const waiting = s.waiting ? (counts.length ? `Waiting: ${counts.map(([k, n]) => kind(k, n)).join(", ")}.` : "Nothing waiting.") : "";
  const upcoming = s.state === "converting" ? s.queue : s.waiting?.convert ?? [];
  const next = upcoming.length ? `Next: ${upcoming.slice(0, 5).map(pdfName).join(", ")}${upcoming.length > 5 ? "…" : ""}` : "";
  const left = Object.entries(s.background ?? {}).filter(([, n]) => n > 0);
  const background = s.background
    ? left.length ? `Background: ${left.map(([k, n]) => `${JOBS[k] ?? k}: ${n.toLocaleString()} left`).join(" · ")}` : "Background jobs: all caught up."
    : "";
  return { now: what || "Waiting for work.", bar, stalled, waiting, next, background };
}
