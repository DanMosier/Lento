/**
 * "Find PDFs to split": the PC's watcher reads every library PDF for signs that it holds several pieces (the same
 * rules as the splitter's Suggest splits, in lento_library/split_scan.py), marks each one checked, and writes what it
 * found to requests/_split_scan.json. The app only asks it to start or stop and shows the results: reading thousands
 * of PDFs on a phone would mean downloading gigabytes. Pure functions, so they are tested on their own.
 */
import type { Cut } from "../split/plan";
import { splitKey, type SplitList } from "./split-list";

export const SCAN_FILE = "_split_scan.json";
export const scanRequest = (id: string): string => `split_scan__${id}.json`;

/** set: the PDF's name says it holds several (or it has bookmarks); parts: a score and its part; pieces: anything else. */
export type ScanKind = "set" | "parts" | "pieces";
export const KINDS: ScanKind[] = ["set", "parts", "pieces"];

export interface ScanItem {
  piece: string;
  pdf: string;
  pages: number;
  pieces: number;
  kind: ScanKind;
  cuts: Cut[];
}

export interface ScanResults {
  state: "scanning" | "done" | "stopped" | "idle";
  at: string; // when the PC last wrote it
  total: number; // library PDFs
  checked: number;
  items: ScanItem[]; // worth splitting, most likely first
}

const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);

/** Accepts anything (Drive's file, maybe from an older watcher) and keeps only what makes sense. */
export function parseScan(raw: unknown): ScanResults | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Record<string, unknown>;
  if (d.format !== "lento-split-scan" || !d.files || typeof d.files !== "object") return null;
  const items: ScanItem[] = [];
  for (const [k, v] of Object.entries(d.files as Record<string, unknown>)) {
    const e = v as Record<string, unknown> | null;
    const slash = k.indexOf("/");
    if (!e || slash < 1 || e.error || num(e.pieces, 1) < 2) continue;
    const kind = KINDS.includes(e.kind as ScanKind) ? (e.kind as ScanKind) : "pieces";
    const cuts: Cut[] = [];
    for (const c of Array.isArray(e.cuts) ? (e.cuts as Record<string, unknown>[]) : []) {
      if (!c || typeof c.page !== "number") continue;
      cuts.push({ page: c.page, y: num(c.y), ...(typeof c.why === "string" ? { why: c.why } : {}), ...(typeof c.title === "string" ? { title: c.title } : {}) });
    }
    items.push({ piece: k.slice(0, slash), pdf: k.slice(slash + 1), pages: num(e.pages), pieces: num(e.pieces), kind, cuts });
  }
  const order = (i: ScanItem) => KINDS.indexOf(i.kind);
  items.sort((a, b) => order(a) - order(b) || b.pieces - a.pieces || a.piece.localeCompare(b.piece));
  const state = ["scanning", "done", "stopped", "idle"].includes(d.state as string) ? (d.state as ScanResults["state"]) : "idle";
  return { state, at: typeof d.at === "string" ? d.at : "", total: num(d.total), checked: num(d.checked), items };
}

/** The suggestions still to look at: anything already on the To split list (flagged, done or taken off) is left out. */
export function openSuggestions(scan: ScanResults | null, list: SplitList): ScanItem[] {
  return scan ? scan.items.filter((i) => !list.entries[splitKey(i.piece, i.pdf)]) : [];
}

export function countByKind(items: ScanItem[]): Record<ScanKind | "all", number> {
  const out = { all: items.length, set: 0, parts: 0, pieces: 0 };
  for (const i of items) out[i.kind]++;
  return out;
}

export const KIND_LABEL: Record<ScanKind, string> = { set: "Sets", parts: "Score + part", pieces: "Other" };

/** One line under a suggestion: how many pieces, where they start, and why. */
export function describe(i: ScanItem): string {
  const starts = i.cuts.map((c) => (c.y > 0 ? `${c.page} (partway)` : String(c.page)));
  const what = i.kind === "parts" ? "a score and a part" : `${i.pieces} pieces`;
  const where = starts.length ? ` · new piece on p. ${starts.slice(0, 8).join(", ")}${starts.length > 8 ? "…" : ""}` : "";
  return `${what} in ${i.pages} pages${where}`;
}

/** What the PC has done so far, in a sentence. */
export function progressText(scan: ScanResults | null, asked: boolean, open: number): string {
  if (!scan) return asked ? "Asked your PC to start. It reads a few PDFs at a time, between conversions." : "Your PC hasn't scanned the library yet.";
  const n = (x: number) => x.toLocaleString("en-US");
  const found = open ? ` ${n(open)} to look at.` : "";
  if (scan.state === "scanning") return `Scanning on your PC: ${n(scan.checked)} of ${n(scan.total)} PDFs checked.${found}`;
  const left = Math.max(0, scan.total - scan.checked);
  if (scan.state === "stopped") return `Stopped: ${n(scan.checked)} of ${n(scan.total)} PDFs checked.${found}`;
  return `${n(scan.checked)} PDFs checked${left ? `, ${n(left)} new since` : ""}.${found || " Nothing left to look at."}`;
}
