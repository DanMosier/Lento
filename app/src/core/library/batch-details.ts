/**
 * Settings › Batch import data, as the app sees it: the request that asks the PC to look many pieces up online at
 * once (lento_library/batch_details.py, the same lookup as Library › piece › Edit › Import data), its small progress
 * file, and the list of what it found for Daniel to go through. Pure functions, tested on their own; the screen is
 * settings/batch-details.ts.
 *
 * Nothing is written to the catalog by a batch. Each piece is taken in the Edit panel with Use / Use all and Save,
 * which locks it as any Edit does.
 */
import { changes, type Check } from "./details";
import type { Piece } from "./model";

export const BATCH_FILE = "details-batch.json"; // library folder: the batch and what it found (can be large)
export const BATCH_PROGRESS = "_details_batch.json"; // requests/: a few numbers, read every few seconds
export type BatchStep = "start" | "stop" | "resume" | "clear";
export type Which = "missing" | "all";
export const batchRequestFile = (id: string): string => `details_batch__${id}.json`;

export interface BatchProgress {
  state: "none" | "running" | "stopped" | "done";
  which?: Which;
  asked?: string;
  finished?: string;
  at?: string;
  total: number;
  done: number;
  left: number;
  found: number;
  /** Found with something the piece doesn't have yet. */
  new: number;
  message?: string;
}

export interface BatchState {
  state?: BatchProgress["state"];
  asked?: string;
  results: Record<string, Check>;
}

export function parseProgress(data: unknown): BatchProgress | null {
  const d = data as Partial<BatchProgress> | null;
  if (!d || typeof d !== "object" || typeof d.state !== "string") return null;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return { ...d, state: d.state, total: n(d.total), done: n(d.done), left: n(d.left), found: n(d.found), new: n(d.new) } as BatchProgress;
}

export function parseBatch(data: unknown): BatchState {
  const d = data as Partial<BatchState> | null;
  return { ...(d ?? {}), results: d && typeof d.results === "object" && d.results ? d.results : {} };
}

export function newBatchRequest(step: BatchStep, which: Which = "missing", now = new Date()): { id: string; step: BatchStep; which: Which; made: string } {
  const id = `${now.toISOString().replace(/[-:.TZ]/g, "")}-${Math.random().toString(36).slice(2, 7)}`;
  return { id, step, which, made: now.toISOString() };
}

/** How far it has got, in a sentence, and the share done (0-1) for the bar. */
export function progressLine(p: BatchProgress | null, secondsPerPiece = 5): { text: string; share: number | null } {
  if (!p || p.state === "none") return { text: "", share: null };
  const share = p.total ? Math.min(1, p.done / p.total) : 1;
  const of = `${p.done.toLocaleString()} of ${p.total.toLocaleString()} piece${p.total === 1 ? "" : "s"}`;
  const found = p.done ? ` Found ${p.found.toLocaleString()} online, ${p.new.toLocaleString()} with something new.` : "";
  const why = p.message ? ` ${p.message}` : "";
  if (p.state === "done") return { text: p.total ? `Done: looked up ${of}.${found}${why}` : p.message || "No pieces to look up.", share: p.total ? 1 : null };
  if (p.state === "stopped") return { text: `Stopped after ${of}.${found} Carry on picks up where it stopped.`, share };
  const mins = Math.round((p.left * secondsPerPiece) / 60);
  const eta = !p.left ? "" : mins >= 90 ? ` About ${Math.round(mins / 60)} hours of PC time to go.` : ` About ${Math.max(1, mins)} min of PC time to go.`;
  return { text: `Your PC has looked up ${of}.${found}${eta}${why}`, share };
}

export interface ReviewItem {
  piece: Piece;
  check: Check;
  /** How many fields the find would change or fill. */
  changed: number;
}

/** The pieces a batch found something new for, still in the library and not yet taken (`done`, saved or skipped on
 * this device): likely matches after sure ones, then by title. */
export function toReview(pieces: Piece[], batch: BatchState, done: ReadonlySet<string> = new Set()): ReviewItem[] {
  const out: ReviewItem[] = [];
  for (const p of pieces) {
    const c = batch.results[p.id];
    if (!c?.found || done.has(p.id)) continue;
    const changed = changes(p, c).length;
    if (changed) out.push({ piece: p, check: c, changed });
  }
  return out.sort((a, b) => Number(!!b.check.sure) - Number(!!a.check.sure) || a.piece.title.localeCompare(b.piece.title));
}
