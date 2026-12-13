/**
 * Filing new downloads, as the app sees it: the PC's organize-plan.csv (one row per score file waiting to be filed:
 * where it is now, the piece_id and variant it will get, and whether to move it), edits made in the app that the
 * PC hasn't written into the plan yet, and the request that asks the PC's watcher to save them or file a batch.
 * Pure functions, tested on their own; organize-ui.ts draws them.
 */

export const PLAN_FILE = "organize-plan.csv";
export const RESULT_FILE = "_organize.json";

export type Action = "move" | "check" | "skip";

export interface PlanRow {
  batch: string;
  source: string; // path inside the library folder, e.g. "New downloads (to file)/Elgar - Salut d'amour.pdf"
  piece_id: string;
  variant: string;
  action: Action | string;
  composer: string;
  title: string;
  note: string;
  /** When the file arrived in the folder (ISO time, from the PC); "" from an older PC. */
  added?: string;
}

/** The fields the app may change in a row. */
export type Edit = Partial<Pick<PlanRow, "piece_id" | "variant" | "action" | "composer" | "title">>;
export type Edits = Record<string, Edit>; // by source

/** What the watcher says after doing a request (requests/_organize.json). */
export interface OrganizeResult {
  at?: string;
  last?: { id: string; step: string; batch?: string; ok: boolean; message?: string; problems?: string[]; moved?: number; at?: string };
  /** The last few answers, newest last: two requests can be answered between two looks. */
  recent?: { id: string; step: string; batch?: string; ok: boolean; message?: string; moved?: number; at?: string }[];
  /** Batches filed so far that Undo can put back. */
  filed?: { batch: string; files: number }[];
}

export type Step = "save" | "plan" | "apply" | "undo";

export interface OrganizeRequest {
  id: string;
  made: string;
  step: Step;
  batch?: string;
  /** step "plan": start over, with new guesses for every file (the plan's edits are dropped). */
  fresh?: boolean;
  /** step "apply": file only these rows (by source) of the batch, the ones ticked in the app. */
  sources?: string[];
  edits: Edits;
}

// the same rules as lento_library (ID_RE, VARIANT_RE)
const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*(_[a-z0-9]+(-[a-z0-9]+)*){1,2}$/;
const VARIANT_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Why a piece_id can't be used, or "" if it's fine. */
export function idProblem(id: string): string {
  if (!id.trim()) return "Give it a piece_id.";
  return ID_RE.test(id.trim()) ? "" : "Use composer_title: lowercase letters and digits, words joined by - and one _ after the composer.";
}

export function variantProblem(v: string): string {
  if (!v.trim()) return "Give it a variant (for example score, cello or piano).";
  return VARIANT_RE.test(v.trim()) ? "" : "Use lowercase words joined by - (for example cello-piano).";
}

/** Turns free text into piece_id-style words: "Saint-Saëns Le Cygne" -> "saint-saens-le-cygne". */
export function slug(text: string): string {
  return text
    .replace(/['’](?=\w)/g, "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** RFC 4180 CSV (quotes, doubled quotes, newlines inside quotes), with or without a byte-order mark. */
export function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') (cell += '"'), i++;
        else quoted = false;
      } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") row.push(cell), (cell = "");
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      out.push(row);
      (row = []), (cell = "");
    } else cell += c;
  }
  if (cell || row.length) row.push(cell), out.push(row);
  return out.filter((r) => r.some((c) => c !== ""));
}

export function parsePlan(text: string): PlanRow[] {
  const [head, ...body] = parseCsv(text);
  if (!head) return [];
  const at = (name: string) => head.indexOf(name);
  const cols = ["batch", "source", "piece_id", "variant", "action", "composer", "title", "note", "added"] as const;
  const idx = cols.map(at);
  if (idx[1] < 0) throw new Error("organize-plan.csv has no source column.");
  return body.map((r) => {
    const row = {} as Record<(typeof cols)[number], string>;
    cols.forEach((c, k) => (row[c] = idx[k] >= 0 ? (r[idx[k]] ?? "").trim() : ""));
    row.action = row.action.toLowerCase() || "move";
    return row as PlanRow;
  });
}

/** The row with this device's unsent edits laid over it. */
export function withEdit(row: PlanRow, edits: Edits): PlanRow {
  const e = edits[row.source];
  return e ? { ...row, ...e } : row;
}

/** Drops edits that the plan already has (the PC wrote them in) or whose row is gone (filed since). */
export function pruneEdits(rows: PlanRow[], edits: Edits): Edits {
  const by = new Map(rows.map((r) => [r.source, r]));
  const out: Edits = {};
  for (const [source, e] of Object.entries(edits)) {
    const r = by.get(source);
    if (!r) continue;
    const left = Object.fromEntries(Object.entries(e).filter(([k, v]) => r[k as keyof PlanRow] !== v)) as Edit;
    if (Object.keys(left).length) out[source] = left;
  }
  return out;
}

/** Sets one field of a row's edit; an edit back to the plan's own value is dropped. Returns new edits. */
export function setEdit(edits: Edits, row: PlanRow, field: keyof Edit, value: string): Edits {
  const e: Edit = { ...(edits[row.source] ?? {}) };
  if (row[field] === value) delete e[field];
  else e[field] = value;
  const out = { ...edits };
  if (Object.keys(e).length) out[row.source] = e;
  else delete out[row.source];
  return out;
}

export function fileName(source: string): string {
  return source.slice(source.lastIndexOf("/") + 1);
}

export function extOf(source: string): string {
  const name = fileName(source);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

/** Where the file goes: pieces/<id>/<id>__<variant>.<ext>. */
export function destName(r: PlanRow): string {
  return `${r.piece_id}__${r.variant}${extOf(r.source)}`;
}

export interface BatchSummary {
  batch: string;
  move: number;
  check: number;
  skip: number;
}

export function batches(rows: PlanRow[]): BatchSummary[] {
  const by = new Map<string, BatchSummary>();
  for (const r of rows) {
    const b = by.get(r.batch) ?? { batch: r.batch, move: 0, check: 0, skip: 0 };
    if (r.action === "move" || r.action === "check" || r.action === "skip") b[r.action]++;
    by.set(r.batch, b);
  }
  return [...by.values()].sort((a, b) => b.move + b.check - (a.move + a.check) || a.batch.localeCompare(b.batch));
}

/**
 * What would stop the PC filing a batch, by source: a bad piece_id or variant, or two files that would get the same
 * name. The PC checks again and moves nothing if any is left, so this just saves a round trip.
 */
export function problems(rows: PlanRow[], taken: Set<string> = new Set()): Map<string, string> {
  const out = new Map<string, string>();
  const dests = new Map<string, string>();
  for (const r of rows) {
    if (r.action !== "move") continue;
    const p = idProblem(r.piece_id) || variantProblem(r.variant);
    if (p) {
      out.set(r.source, p);
      continue;
    }
    const d = destName(r);
    const other = dests.get(d);
    if (other !== undefined || taken.has(d)) {
      out.set(r.source, `Another file would also be named ${d}: change its variant.`);
      if (other) out.set(other, `Another file would also be named ${d}: change its variant.`);
    } else dests.set(d, r.source);
  }
  return out;
}

export type Show = "move" | "check" | "skip" | "edited" | "problems";

/** The rows of one batch to list, filtered by what to show and a search over names. */
export function visible(rows: PlanRow[], batch: string, show: Show, query: string, edits: Edits, bad: Map<string, string>): PlanRow[] {
  const q = slug(query);
  return rows.filter((r) => {
    if (r.batch !== batch) return false;
    if (show === "edited" ? !edits[r.source] : show === "problems" ? !bad.has(r.source) : r.action !== show) return false;
    if (!q) return true;
    return slug(`${r.source} ${r.piece_id} ${r.variant} ${r.composer} ${r.title}`).includes(q);
  });
}

export function newRequest(step: Step, edits: Edits, batch?: string, now = new Date(), fresh = false, sources?: string[]): OrganizeRequest {
  const id = `${now.toISOString().replace(/[-:.TZ]/g, "")}-${Math.random().toString(36).slice(2, 7)}`;
  return { id, made: now.toISOString(), step, ...(batch ? { batch } : {}), ...(fresh ? { fresh } : {}), ...(sources?.length ? { sources } : {}), edits };
}

/** The rows with the ticked ones first, each group in its own order. */
export function tickedFirst(rows: PlanRow[], ticked: Set<string>): PlanRow[] {
  if (!ticked.size) return rows;
  return [...rows.filter((r) => ticked.has(r.source)), ...rows.filter((r) => !ticked.has(r.source))];
}

/** What "File" would move from a batch's rows: the ticked files to file, or every file to file when none is ticked. */
export function toFile(rows: PlanRow[], ticked: Set<string>): { rows: PlanRow[]; ticked: boolean } {
  const move = rows.filter((r) => r.action === "move");
  const mine = move.filter((r) => ticked.has(r.source));
  return mine.length ? { rows: mine, ticked: true } : { rows: move, ticked: false };
}

export const requestFile = (r: OrganizeRequest): string => `organize__${r.id}.json`;

/** The PC's answer to the request with this id, if it has answered it (the latest answer, or one of the recent). */
export function answerTo(result: OrganizeResult | null, id: string): OrganizeResult["last"] | null {
  if (!result) return null;
  if (result.last?.id === id) return result.last;
  return result.recent?.find((r) => r.id === id) ?? null;
}

/** Minutes after which a request still unanswered may be given up on in the app. */
export const GIVE_UP_MIN = 10;
