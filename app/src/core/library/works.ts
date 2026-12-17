/**
 * Works: a larger piece made of movements (Beethoven's Symphony No. 9 and its four movements), shown in the Library
 * as one row that opens to its movements. Each movement stays its own piece, with its own folder, PDF, MusicXML and
 * practice settings; a work only says which pieces belong together, and in what order.
 *
 * Kept like favorites and setlists (lists.ts): on each device at once, and in lento-works.json beside library.json in
 * Drive, merged work by work, newest change winning. A file of its own, so an older copy of the app (which doesn't
 * know works) can never drop them while saving lento-lists.json. A movement can be "inbox:<path>" while its PDF waits
 * in inbox/ (a split PDF): the PC swaps in the piece id when it files it, as it does for setlists.
 *
 * Pure functions, tested on their own.
 */
import { fold, type Piece } from "./model";
import { mergeRenames, parseRenames, renameIds, type RenameBatch } from "./renames";

export interface Work {
  id: string;
  title: string;
  /** Set when it differs from the movements' own composer (normally empty: the movements say). */
  composer?: string;
  /** Piece ids in playing order (or "inbox:<path>" for a PDF not filed yet). */
  movements: string[];
  created: number;
  updated: number;
  deleted?: boolean;
}

export interface Works {
  format: "lento-works";
  version: 1;
  works: Record<string, Work>;
  renamed?: RenameBatch[]; // pieces the PC renamed (renames.ts), applied to both copies before merging
}

export const WORKS_FILE = "lento-works.json";
/** Favorites of a whole work are kept with the pieces', under this prefix. */
export const WORK_KEY = "work:";

export const emptyWorks = (): Works => ({ format: "lento-works", version: 1, works: {} });

export function parseWorks(raw: unknown): Works {
  const out = emptyWorks();
  const r = raw as Partial<Works> | null;
  if (!r || typeof r !== "object" || !r.works || typeof r.works !== "object") return out;
  for (const [id, w] of Object.entries(r.works)) {
    if (!w || typeof w.title !== "string" || !Array.isArray(w.movements) || typeof w.created !== "number") continue;
    out.works[id] = {
      id,
      title: w.title,
      ...(typeof w.composer === "string" && w.composer ? { composer: w.composer } : {}),
      movements: [...new Set(w.movements.filter((m): m is string => typeof m === "string"))],
      created: w.created,
      updated: typeof w.updated === "number" ? w.updated : w.created,
      ...(w.deleted ? { deleted: true } : {}),
    };
  }
  const renamed = parseRenames((r as { renamed?: unknown }).renamed);
  if (renamed.length) out.renamed = renamed;
  return out;
}

/** Both copies together, the newer change to each work winning. */
export function mergeWorks(a: Works, b: Works): Works {
  const renamed = mergeRenames(a.renamed, b.renamed);
  a = applyRenames(a, renamed);
  b = applyRenames(b, renamed);
  const out = emptyWorks();
  if (renamed.length) out.renamed = renamed;
  for (const id of new Set([...Object.keys(a.works), ...Object.keys(b.works)])) {
    const x = a.works[id];
    const y = b.works[id];
    out.works[id] = !x ? y : !y ? x : y.updated > x.updated ? y : x;
  }
  return out;
}

/** The works with every rename applied to their movements. */
export function applyRenames(w: Works, renamed: RenameBatch[]): Works {
  if (!renamed.length) return w;
  const works: Record<string, Work> = {};
  for (const [id, x] of Object.entries(w.works)) works[id] = { ...x, movements: renameIds(renamed, x.movements) };
  return { ...w, works, renamed };
}

export function sameWorks(a: Works, b: Works): boolean {
  const key = (w: Works) => JSON.stringify(Object.keys(w.works).sort().map((k) => w.works[k]));
  return key(a) === key(b);
}

/** The works to show, A-Z. */
export function liveWorks(w: Works): Work[] {
  return Object.values(w.works)
    .filter((x) => !x.deleted)
    .sort((a, b) => collator.compare(a.title, b.title));
}

/** Piece id -> the work it is a movement of. */
export function workOfPiece(w: Works): Map<string, Work> {
  const m = new Map<string, Work>();
  for (const x of Object.values(w.works)) if (!x.deleted) for (const p of x.movements) m.set(p, x);
  return m;
}

export function newWorkId(now = Date.now()): string {
  return `w${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Takes these pieces out of any other work (a piece is a movement of one work at most). */
function release(w: Works, pieces: string[], keep: string, now: number): Record<string, Work> {
  const out = { ...w.works };
  const set = new Set(pieces);
  for (const x of Object.values(w.works)) {
    if (x.id === keep || x.deleted || !x.movements.some((m) => set.has(m))) continue;
    const left = x.movements.filter((m) => !set.has(m));
    out[x.id] = { ...x, movements: left, updated: Math.max(now, x.updated + 1), ...(left.length ? {} : { deleted: true }) };
  }
  return out;
}

export function createWork(w: Works, title: string, movements: string[], now = Date.now(), id = newWorkId(now), composer = ""): { works: Works; id: string } {
  const ms = [...new Set(movements)];
  const work: Work = { id, title: title.trim() || "Untitled work", ...(composer.trim() ? { composer: composer.trim() } : {}), movements: ms, created: now, updated: now };
  return { works: { ...w, works: { ...release(w, ms, id, now), [id]: work } }, id };
}

/** Changes a work's title, composer or movements (marking it changed now). No movements left deletes it. */
export function editWork(w: Works, id: string, change: { title?: string; composer?: string; movements?: string[] }, now = Date.now()): Works {
  const x = w.works[id];
  if (!x || x.deleted) return w;
  const next: Work = { ...x, updated: Math.max(now, x.updated + 1) };
  if (change.title !== undefined) next.title = change.title.trim() || x.title;
  if (change.composer !== undefined) {
    if (change.composer.trim()) next.composer = change.composer.trim();
    else delete next.composer;
  }
  let works = w.works;
  if (change.movements) {
    next.movements = [...new Set(change.movements)];
    works = release(w, next.movements, id, now);
    if (!next.movements.length) next.deleted = true;
  }
  return { ...w, works: { ...works, [id]: next } };
}

/** A work as a choice in a list: its title and composer, since many works share a title (Symphony No. 5). */
export function workChoiceLabel(title: string, composer = ""): string {
  const c = composer.trim();
  return c ? `${title} · ${c}` : title;
}

export function addToWork(w: Works, id: string, piece: string, now = Date.now()): Works {
  const x = w.works[id];
  if (!x || x.movements.includes(piece)) return w;
  return editWork(w, id, { movements: [...x.movements, piece] }, now);
}

export function removeFromWork(w: Works, piece: string, now = Date.now()): Works {
  const x = workOfPiece(w).get(piece);
  return x ? editWork(w, x.id, { movements: x.movements.filter((m) => m !== piece) }, now) : w;
}

export function moveInWork(w: Works, id: string, index: number, by: -1 | 1, now = Date.now()): Works {
  const x = w.works[id];
  const to = index + by;
  if (!x || to < 0 || to >= x.movements.length) return w;
  const ms = [...x.movements];
  [ms[index], ms[to]] = [ms[to], ms[index]];
  return editWork(w, id, { movements: ms }, now);
}

/** Ungroups: the movements become pieces of their own again. */
export function deleteWork(w: Works, id: string, now = Date.now()): Works {
  const x = w.works[id];
  if (!x) return w;
  return { ...w, works: { ...w.works, [id]: { ...x, movements: [], deleted: true, updated: Math.max(now, x.updated + 1) } } };
}

// ---- showing a work in the Library ----

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

export interface WorkView {
  work: Work;
  /** The work as one Library row: its title, the movements' details, all their files. */
  piece: Piece;
  /** Its movements in the library, in order (pieces not in library.json yet are left out). */
  movements: Piece[];
}

const FIRST = ["catalog_no", "key", "year", "genre", "instrumentation", "level"] as const;

/** The work's row: the title it was given, and what its movements say (the first that says, in order). */
export function workPiece(work: Work, movements: Piece[]): Piece {
  const p: Piece = { id: WORK_KEY + work.id, title: work.title, composer: work.composer || mostCommon(movements.map((m) => m.composer)), files: movements.flatMap((m) => m.files) };
  for (const k of FIRST) {
    const v = movements.find((m) => m[k])?.[k];
    if (v) p[k] = v;
  }
  const tags = [...new Set(movements.flatMap((m) => m.tags ?? []))].sort();
  if (tags.length) p.tags = tags;
  if (movements.some((m) => m.musicxml)) p.musicxml = true;
  const found = movements.map((m) => m.discovered).filter((d): d is string => !!d).sort();
  if (found.length) p.discovered = found[0];
  if (movements.length && movements.every((m) => m.locked)) p.locked = true;
  return p;
}

function mostCommon(values: string[]): string {
  const n = new Map<string, number>();
  for (const v of values) if (v) n.set(v, (n.get(v) ?? 0) + 1);
  let best = "";
  for (const [v, k] of n) if (k > (n.get(best) ?? 0)) best = v;
  return best;
}

/** Every live work that has at least one movement in the library, keyed by work id. */
export function workViews(w: Works, byId: Map<string, Piece>): Map<string, WorkView> {
  const out = new Map<string, WorkView>();
  for (const work of Object.values(w.works)) {
    if (work.deleted) continue;
    const movements = work.movements.map((id) => byId.get(id)).filter((p): p is Piece => !!p);
    if (movements.length) out.set(work.id, { work, piece: workPiece(work, movements), movements });
  }
  return out;
}

/** What to call a movement in its work: its own title without the work's title in front ("Symphony No. 9: II.
 * Molto vivace" in "Symphony No. 9" is "II. Molto vivace"), numbered. */
export function movementLabel(work: Pick<Work, "title">, p: Pick<Piece, "title">, index: number): string {
  const t = p.title.trim();
  const w = work.title.trim();
  let rest = t;
  if (w && fold(t).startsWith(fold(w)) && t.length > w.length) rest = t.slice(w.length).replace(/^[\s,:;.\-–—()]+/, "");
  // its own number goes too ("Mvt 2: Molto vivace", "II. Molto vivace"): the label is numbered already
  const bare = rest.replace(/^(?:(?:mvt|mvmt|movt|mov|movement|satz)\.?\s*(?:\d{1,2}|[ivx]{1,4})\b|(?:\d{1,2}|[IVX]{1,4})\.(?=\s))[\s,:;.\-–—()]*/i, "");
  return `${index + 1}. ${bare || rest || t}`;
}

// ---- suggesting works from titles ----

const ROMAN: Record<string, number> = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10, xi: 11, xii: 12 };
/** A suite's dances in their usual order, so "Suite No. 1 - Courante" is movement 3. */
const DANCES = ["prelude", "praeludium", "allemande", "courante", "corrente", "sarabande", "menuet", "minuet", "bourree", "gavotte", "gigue"];

const num = (s: string): number => (/^\d+$/.test(s) ? Number(s) : (ROMAN[s.toLowerCase()] ?? Number.NaN));

/**
 * Reads a title as "<work> <movement>", or null: "Symphony No. 9 - Mvt. 2", "Sonata, 2nd movement", "Suite No. 1:
 * I. Prelude", "Suite No. 3 - Bourrée I". The number orders the movements.
 */
export function splitTitle(title: string): { base: string; n: number } | null {
  const t = title.normalize("NFC").trim();
  let m = t.match(/^(.+?)[\s,:;.\-–—(]+(?:mvt|mvmt|movt|mov|movement|satz)\.?\s*(\d{1,2}|[ivx]{1,4})\b/i);
  if (m && !Number.isNaN(num(m[2]))) return { base: tidy(m[1]), n: num(m[2]) };
  m = t.match(/^(.+?)[\s,:;.\-–—(]+(\d{1,2})(?:st|nd|rd|th)\s+(?:mvt|mvmt|movt|mov|movement)\b/i);
  if (m) return { base: tidy(m[1]), n: Number(m[2]) };
  m = t.match(/^(.+?)\s*[,:;\-–—]\s*([IVX]{1,4}|\d{1,2})\.\s+\S/);
  if (m && !Number.isNaN(num(m[2]))) return { base: tidy(m[1]), n: num(m[2]) };
  const f = fold(t);
  for (let i = 0; i < DANCES.length; i++) {
    const d = f.match(new RegExp(`^(.+?)[\\s,:;.()]+${DANCES[i]}s?\\b(?:\\s+(i{1,3}|\\d))?`));
    if (d && /\b(suite|partita|sonata)\b/.test(d[1])) {
      const base = t.slice(0, d[1].length);
      return { base: tidy(base), n: i + 1 + (d[2] ? num(d[2]) / 10 : 0) };
    }
  }
  return null;
}

const tidy = (s: string): string => s.replace(/[\s,:;.\-–—(]+$/, "").trim();
const groupKey = (composer: string, base: string): string => `${fold(composer).replace(/[^a-z0-9 ]/g, "").trim()}|${fold(base).replace(/[^a-z0-9]+/g, " ").trim()}`;

export interface Suggestion {
  title: string;
  composer: string;
  /** In movement order. */
  pieces: Piece[];
}

/** Pieces by the same composer whose titles read as movements of the same work, and aren't in a work yet. */
export function suggestWorks(pieces: Piece[], taken: Set<string> = new Set()): Suggestion[] {
  const groups = new Map<string, { title: string; composer: string; items: { p: Piece; n: number }[] }>();
  for (const p of pieces) {
    if (taken.has(p.id)) continue;
    const s = splitTitle(p.title);
    if (!s || !s.base) continue;
    const key = groupKey(p.composer, s.base);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { title: s.base, composer: p.composer, items: [] }));
    g.items.push({ p, n: s.n });
  }
  const out: Suggestion[] = [];
  for (const g of groups.values()) {
    if (g.items.length < 2) continue;
    g.items.sort((a, b) => a.n - b.n || collator.compare(a.p.title, b.p.title));
    out.push({ title: g.title, composer: g.composer, pieces: g.items.map((i) => i.p) });
  }
  return out.sort((a, b) => collator.compare(a.composer, b.composer) || collator.compare(a.title, b.title));
}

/** The suggestion this piece is in, if any. */
export function suggestionFor(p: Piece, pieces: Piece[], taken: Set<string>): Suggestion | null {
  const s = splitTitle(p.title);
  if (!s || taken.has(p.id)) return null;
  const key = groupKey(p.composer, s.base);
  const same = pieces.filter((q) => {
    if (q === p) return true;
    if (taken.has(q.id) || fold(q.composer) !== fold(p.composer)) return false;
    const t = splitTitle(q.title);
    return !!t && groupKey(q.composer, t.base) === key;
  });
  return same.length > 1 ? (suggestWorks(same, taken)[0] ?? null) : null;
}

/** A name for pieces grouped by hand: what their titles start with, or the first title. */
export function commonTitle(titles: string[]): string {
  const bases = titles.map((t) => splitTitle(t)?.base ?? t);
  if (bases.length && bases.every((b) => fold(b) === fold(bases[0]))) return bases[0];
  let pre = titles[0] ?? "";
  for (const t of titles.slice(1)) {
    let i = 0;
    while (i < pre.length && i < t.length && pre[i].toLowerCase() === t[i].toLowerCase()) i++;
    pre = pre.slice(0, i);
  }
  const sep = /[\s,:;.\-–—]/;
  const midWord = pre && !sep.test(pre[pre.length - 1]) && titles.some((t) => t.length > pre.length && !sep.test(t[pre.length]));
  if (midWord) pre = pre.replace(/\S+$/, "");
  pre = tidy(pre);
  return pre.length >= 4 ? pre : (titles[0] ?? "");
}
