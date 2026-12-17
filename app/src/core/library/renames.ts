/**
 * Renamed pieces: after `lento-library rename` (lento_library/rename.py) gives folders readable "Composer - Title"
 * names, the PC writes what it renamed into lento-lists.json, lento-works.json and lento-split.json under "renamed".
 * A device's saved copy can still hold the old ids. Merging would bring those back, so before every merge both copies
 * go through every rename first, oldest first. An undo is a later rename that goes the other way.
 *
 * Pure functions, tested on their own.
 */

export interface RenameBatch {
  at: number; // ms since 1970, when the PC renamed (or undid)
  pieces: Record<string, string>; // old piece id -> new piece id
  files?: Record<string, string>; // old file name -> new file name (only where file names matter: the split list)
}

const isMap = (v: unknown): v is Record<string, string> =>
  !!v && typeof v === "object" && Object.values(v as object).every((x) => typeof x === "string");

export function parseRenames(raw: unknown): RenameBatch[] {
  if (!Array.isArray(raw)) return [];
  const out: RenameBatch[] = [];
  for (const b of raw as Partial<RenameBatch>[]) {
    if (!b || typeof b.at !== "number" || !isMap(b.pieces)) continue;
    out.push({ at: b.at, pieces: b.pieces, ...(isMap(b.files) ? { files: b.files } : {}) });
  }
  return out.sort((x, y) => x.at - y.at);
}

/** Every rename either copy knows, once each, oldest first. */
export function mergeRenames(a: RenameBatch[] = [], b: RenameBatch[] = []): RenameBatch[] {
  const by = new Map<number, RenameBatch>();
  for (const r of [...a, ...b]) by.set(r.at, by.get(r.at) ?? r);
  return [...by.values()].sort((x, y) => x.at - y.at);
}

export function renamePiece(batches: RenameBatch[], id: string): string {
  let out = id;
  for (const b of batches) out = Object.prototype.hasOwnProperty.call(b.pieces, out) ? b.pieces[out] : out;
  return out;
}

export function renameFile(batches: RenameBatch[], name: string): string {
  let out = name;
  for (const b of batches) if (b.files && Object.prototype.hasOwnProperty.call(b.files, out)) out = b.files[out];
  return out;
}

/** A list of piece ids renamed, each once, in order. */
export function renameIds(batches: RenameBatch[], ids: string[]): string[] {
  return batches.length ? [...new Set(ids.map((id) => renamePiece(batches, id)))] : ids;
}
