/**
 * Which computer runs the jobs this app can't do itself (converting PDFs, filing scores, rebuilding library.json),
 * and what every feature needs. The PC side is the watcher (`lento-library watch`); it reports itself in
 * requests/_status.json, and this turns that into one plain sentence. No Drive calls here: callers fetch the status.
 */
import { store } from "./app";
import { pcOnline, type PcStatus } from "./library/model";

/** "just now", "12 min ago", "3 h ago", or the date. */
export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (!Number.isFinite(s)) return "at an unknown time";
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

export type PcState = "none" | "on" | "busy" | "off";

/** One sentence about the PC for Settings, and its state for colouring. */
export function pcSummary(s: PcStatus | null, now = Date.now()): { state: PcState; name: string; text: string } {
  if (!s) return { state: "none", name: "", text: "No PC has connected to this library yet. Features marked “Your PC” wait until one does." };
  const name = s.pc || "Your PC";
  if (!pcOnline(s, now)) return { state: "off", name, text: `${name} is off or its watcher isn't running (last seen ${ago(s.heartbeat, now)}). PC jobs wait until it's back.` };
  const busy = s.state === "converting" || s.state === "exporting" || s.state === "checking";
  const doing = s.state === "converting" ? "converting PDFs" : s.state === "exporting" ? "exporting MuseScore files" : "checking earlier conversions";
  if (busy) return { state: "busy", name, text: `${name} is on and ${doing} (checked ${ago(s.heartbeat, now)}).` };
  return { state: "on", name, text: `${name} is on and watching (checked ${ago(s.heartbeat, now)}). New jobs start within ${Math.round(s.interval_s || 30)} s.` };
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
  { name: "Library", needs: ["drive"], text: "Browsing and opening scores needs only Google Drive. Your PC keeps the list (library.json) up to date, files new downloads, checks pieces' details online for you to approve in Details, and converts PDFs you queue from here." },
  { name: "Convert PDF", needs: ["drive", "pc"], text: "Choosing, queueing, splitting and reviewing happen here, but the conversion itself runs on your PC with homr (it needs an NVIDIA graphics card). Reconvert and saved fixes also go through the PC." },
  { name: "AI feedback", needs: ["internet"], text: "Sends a take's report to Claude with your own API key. No PC needed." },
];
