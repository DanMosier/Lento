/**
 * Which computer runs the jobs this app can't do itself (converting PDFs, filing scores, rebuilding library.json),
 * and what every feature needs. The PC side is the watcher (`lento-library watch`); it reports itself in
 * requests/_status.json, and this turns that into one plain sentence. No Drive calls here: callers fetch the status.
 */
import { store } from "./app";
import { PC_OFF_AFTER_MS, pcSeen, type HomrLearning, type PcStatus } from "./library/model";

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
    return { time: m ? m[1] : "", text: msg, problem };
  });
}
