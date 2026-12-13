/**
 * Sort and filter for the Import tabs' lists: A-Z, Z-A, newest or oldest added, likely wrong first, and a filter on the
 * PC's check (good / likely wrong / not checked yet). For PDFs the check is the scan grade (lento_library/scan_check.py);
 * for MusicXML it is the converter's own check (quality). Pure apart from `bindOrder`, so it is tested on its own.
 *
 * Fast on a big library: each item's keys are worked out once, then sorted (not worked out again on every compare).
 */
import { store } from "../core/app";
import type { LibraryFile, Piece } from "../core/library/model";

export type SortBy = "worst" | "az" | "za" | "new" | "old";
export type Check = "all" | "good" | "wrong" | "unchecked";
export type Verdict = Exclude<Check, "all">;

export interface Keys<T> {
  title(t: T): string;
  /** When it was added (ISO time); "" when not known (those go last). */
  date(t: T): string;
  verdict(t: T): Verdict;
  /** For "Likely wrong first": lower is worse. */
  rank(t: T): number;
}

const collate = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare;

/** The items that pass `check`, sorted by `sort` (ties by title). */
export function order<T>(items: readonly T[], sort: SortBy, check: Check, k: Keys<T>): T[] {
  const rows: { it: T; t: string; d: string; r: number }[] = [];
  const dated = sort === "new" || sort === "old";
  for (const it of items) {
    if (check !== "all" && k.verdict(it) !== check) continue;
    rows.push({ it, t: k.title(it), d: dated ? k.date(it) : "", r: sort === "worst" ? k.rank(it) : 0 });
  }
  const az = (a: (typeof rows)[number], b: (typeof rows)[number]) => collate(a.t, b.t);
  const cmp =
    sort === "za"
      ? (a: (typeof rows)[number], b: (typeof rows)[number]) => -az(a, b)
      : sort === "worst"
        ? (a: (typeof rows)[number], b: (typeof rows)[number]) => a.r - b.r || az(a, b)
        : dated
          ? (a: (typeof rows)[number], b: (typeof rows)[number]) =>
              a.d === b.d ? az(a, b) : !a.d ? 1 : !b.d ? -1 : (a.d < b.d ? -1 : 1) * (sort === "new" ? -1 : 1)
          : az;
  return rows.sort(cmp).map((r) => r.it);
}

/** A scan grade as good / likely wrong. "Check" counts as likely wrong: it's the PC saying the scan may convert badly. */
export const scanVerdict = (f: LibraryFile): Verdict =>
  f.scan === "good" ? "good" : f.scan === "check" || f.scan === "poor" ? "wrong" : "unchecked";

const SCAN_RANK: Record<string, number> = { poor: 0, check: 1 };
/** poor, check, not graded, good; within a grade, least likely to convert well first. */
export const scanRank = (f: LibraryFile): number =>
  (SCAN_RANK[f.scan ?? ""] ?? (f.scan === "good" ? 3 : 2)) * 1000 + (typeof f.likely === "number" ? f.likely : 100);

/** The converter's check of a MusicXML file: OK is good, REVIEW / UNRELIABLE likely wrong. */
export const qualityVerdict = (f: LibraryFile): Verdict =>
  f.quality === "OK" ? "good" : f.quality === "REVIEW" || f.quality === "UNRELIABLE" ? "wrong" : "unchecked";
const QUALITY_RANK: Record<string, number> = { UNRELIABLE: 0, REVIEW: 1, OK: 3 };
export const qualityRank = (f: LibraryFile): number => QUALITY_RANK[f.quality ?? ""] ?? 2;

/** A PDF's keys (Convert › To convert). */
export const fileKeys = <T extends { piece: Piece; file: LibraryFile }>(): Keys<T> => ({
  title: (it) => it.piece.title,
  date: (it) => it.file.discovered ?? it.piece.discovered ?? "",
  verdict: (it) => scanVerdict(it.file),
  rank: (it) => scanRank(it.file),
});

/** The PDFs a piece is judged by: those without MusicXML yet (all of its PDFs when every one has some). */
function pdfsOf(p: Piece): LibraryFile[] {
  const pdfs = p.files.filter((f) => f.kind === "pdf");
  const open = pdfs.filter((f) => !f.musicxml);
  return open.length ? open : pdfs;
}

/** A piece's keys (Checking on your PC, PDF review): it is likely wrong if any of its PDFs is, good if all are. */
export const pieceKeys: Keys<Piece> = {
  title: (p) => p.title,
  date: (p) => p.discovered ?? "",
  verdict: (p) => {
    let out: Verdict | "" = "";
    for (const f of pdfsOf(p)) {
      const v = scanVerdict(f);
      if (v === "wrong") return v;
      if (v === "unchecked" || !out) out = v;
    }
    return out || "unchecked";
  },
  rank: (p) => {
    let r = Infinity;
    for (const f of pdfsOf(p)) r = Math.min(r, scanRank(f));
    return r === Infinity ? 2100 : r; // no PDF: as not graded
  },
};

export interface OrderState {
  sort: SortBy;
  check: Check;
}

/**
 * Wires a Sort select (and, when given, a check filter select) to a list, keeping the choice on this device.
 * Returns the current choice; `onChange` redraws the list.
 */
export function bindOrder(key: string, sortSel: HTMLSelectElement, checkSel: HTMLSelectElement | null, def: SortBy, onChange: () => void): OrderState {
  const saved = store.get<Partial<OrderState>>(`import.order.${key}`) ?? {};
  const has = (s: HTMLSelectElement, v?: string) => !!v && [...s.options].some((o) => o.value === v);
  const st: OrderState = { sort: has(sortSel, saved.sort) ? saved.sort! : def, check: checkSel && has(checkSel, saved.check) ? saved.check! : "all" };
  sortSel.value = st.sort;
  if (checkSel) checkSel.value = st.check;
  const changed = () => {
    st.sort = sortSel.value as SortBy;
    st.check = (checkSel?.value ?? "all") as Check;
    store.set(`import.order.${key}`, st);
    onChange();
  };
  sortSel.addEventListener("change", changed);
  checkSel?.addEventListener("change", changed);
  return st;
}
