/**
 * "Flag for splitting": PDFs that hold several pieces, noted in the Review window as a reminder to run the PDF
 * splitter on them at the PC. Pure functions, so they are tested on their own.
 *
 * Each device keeps a copy and the library keeps one in Drive (lento-split.json beside library.json), merged entry
 * by entry with the newest change winning, the same way favorites and setlists are. Unflagging and "Done" are kept
 * as dated entries so they win over an older flag from another device.
 */

export type SplitState = "flagged" | "done" | "off";

export interface SplitEntry {
  piece: string; // piece id (its folder under pieces/)
  pdf: string; // the PDF's file name in that folder
  title: string; // shown in the list, so it reads well before the library index has loaded
  state: SplitState;
  flagged: number; // ms since 1970, when it was last flagged
  at: number; // ms since 1970, the last change (flag, done or unflag)
}

export interface SplitList {
  format: "lento-split";
  version: 1;
  entries: Record<string, SplitEntry>; // splitKey(piece, pdf) -> entry
  renamed?: RenameBatch[]; // pieces and PDFs the PC renamed (core/library/renames.ts), applied before merging
}

import { mergeRenames, parseRenames, renameFile, renamePiece, type RenameBatch } from "../core/library/renames";

export const SPLIT_FILE = "lento-split.json";
const STATES: SplitState[] = ["flagged", "done", "off"];

export const splitKey = (piece: string, pdf: string): string => `${piece}/${pdf}`;

export function emptySplit(): SplitList {
  return { format: "lento-split", version: 1, entries: {} };
}

/** Accepts anything (a saved copy, Drive's file) and keeps only what makes sense. */
export function parseSplit(raw: unknown): SplitList {
  const out = emptySplit();
  if (!raw || typeof raw !== "object") return out;
  for (const e of Object.values((raw as Partial<SplitList>).entries ?? {})) {
    if (!e || typeof e.piece !== "string" || typeof e.pdf !== "string" || typeof e.at !== "number" || !STATES.includes(e.state)) continue;
    out.entries[splitKey(e.piece, e.pdf)] = {
      piece: e.piece,
      pdf: e.pdf,
      title: typeof e.title === "string" && e.title ? e.title : e.piece,
      state: e.state,
      flagged: typeof e.flagged === "number" ? e.flagged : e.at,
      at: e.at,
    };
  }
  const renamed = parseRenames((raw as { renamed?: unknown }).renamed);
  if (renamed.length) out.renamed = renamed;
  return out;
}

/** The list with every rename applied: entries under the pieces' and PDFs' current names. */
export function applySplitRenames(l: SplitList, renamed: RenameBatch[]): SplitList {
  if (!renamed.length) return l;
  const out: SplitList = { ...emptySplit(), renamed };
  for (const e of Object.values(l.entries)) {
    const n = { ...e, piece: renamePiece(renamed, e.piece), pdf: renameFile(renamed, e.pdf) };
    const k = splitKey(n.piece, n.pdf);
    const had = out.entries[k];
    if (!had || n.at > had.at) out.entries[k] = n;
  }
  return out;
}

/** Both copies together: per PDF the newer change wins. */
export function mergeSplit(a: SplitList, b: SplitList): SplitList {
  const renamed = mergeRenames(a.renamed, b.renamed);
  a = applySplitRenames(a, renamed);
  b = applySplitRenames(b, renamed);
  const out = emptySplit();
  if (renamed.length) out.renamed = renamed;
  for (const k of new Set([...Object.keys(a.entries), ...Object.keys(b.entries)])) {
    const x = a.entries[k];
    const y = b.entries[k];
    out.entries[k] = !x ? y : !y ? x : y.at > x.at ? y : x;
  }
  return out;
}

export function sameSplit(a: SplitList, b: SplitList): boolean {
  const flat = (l: SplitList) => JSON.stringify(Object.keys(l.entries).sort().map((k) => [k, l.entries[k]]));
  return flat(a) === flat(b);
}

export function isFlagged(l: SplitList, piece: string, pdf: string): boolean {
  return l.entries[splitKey(piece, pdf)]?.state === "flagged";
}

/**
 * May this PDF hold several pieces? Yes if it's on the To split list, or the PC's check counted 2+ pieces in it
 * (`pieces`, the index's split_pieces) and nobody has since marked it done or "not one to split".
 */
export function maySplit(l: SplitList, piece: string, pdf: string, pieces = 0): boolean {
  const s = l.entries[splitKey(piece, pdf)]?.state;
  return s === "flagged" || (pieces >= 2 && !s);
}

/** Is this PDF known to be one piece? You marked it done or "not one to split", or the PC's check read it and found one. */
export function isSingle(l: SplitList, piece: string, pdf: string, checked = false, pieces = 0): boolean {
  return !maySplit(l, piece, pdf, pieces) && (checked || !!l.entries[splitKey(piece, pdf)]);
}

/** Flags a PDF, marks it done, or takes the flag off. Always dated after the entry's last change. */
export function setSplit(l: SplitList, piece: string, pdf: string, title: string, state: SplitState, now = Date.now()): SplitList {
  const k = splitKey(piece, pdf);
  const old = l.entries[k];
  if (old?.state === state && (state !== "flagged" || old.title === title)) return l;
  const at = old ? Math.max(now, old.at + 1) : now;
  const e: SplitEntry = { piece, pdf, title: title || old?.title || piece, state, flagged: state === "flagged" ? at : (old?.flagged ?? at), at };
  return { ...l, entries: { ...l.entries, [k]: e } };
}

/** What's still to split, oldest flag first (the order they were noticed). */
export function flagged(l: SplitList): SplitEntry[] {
  return Object.values(l.entries)
    .filter((e) => e.state === "flagged")
    .sort((a, b) => a.flagged - b.flagged || a.title.localeCompare(b.title));
}

/** Recently marked done, newest first, so a mistaken "Done" can be undone. */
export function recentlyDone(l: SplitList, max = 5): SplitEntry[] {
  return Object.values(l.entries)
    .filter((e) => e.state === "done")
    .sort((a, b) => b.at - a.at)
    .slice(0, max);
}
