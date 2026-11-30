/**
 * Splitting a PDF of several pieces: which pages make up each piece, and what the new files are called. Pure
 * functions, tested on their own. The names follow the PC's splitter (lento_convertpdf/pdf_splitter.py), so a PDF
 * split on the phone looks the same as one split at the PC: "01 - Composer - Title.pdf" in a folder called
 * "<the PDF's name> (split)", in the library's inbox/ (pieces/ only holds scores that have been filed).
 */

export interface Part {
  start: number; // first page, from 1
  end: number; // last page, inclusive
  /** How far down its first page the piece starts (0 = the top, 0.5 = halfway down: the page is cut there). */
  startY: number;
  /** How far down its last page the piece ends (1 = the bottom). */
  endY: number;
  title: string;
  keep: boolean; // left out when false (a page of adverts, the piano part you don't need)
  named?: boolean; // the title was typed in, so it stays as it is (a suggested one follows the part's number)
  why?: string; // why its start was suggested ("new title, first line indented"), shown under it
}

/**
 * A place where a piece starts: a page, and how far down it (0 = the top of the page, the usual case; 0.4 = the page
 * is cut 40% of the way down, between two lines of music). The first piece always starts at the top of page 1.
 */
export interface Cut {
  page: number;
  y: number;
  title?: string; // a title found for the piece that starts here (bookmarks, or large text on the page)
  why?: string; // set on suggested cuts: what gave it away
  manual?: boolean; // placed or moved by hand, so a new round of suggestions leaves it alone
}

/** Cuts closer than this (a fraction of the page's height) are the same cut. */
export const SAME_CUT = 0.03;
/** A cut is never this close to a page's top or bottom: there it means the top of the page (or of the next one). */
export const EDGE = 0.02;

const order = (a: Cut, b: Cut) => a.page - b.page || a.y - b.y;

/** Cuts in order, on real pages, never two in the same place, with the top of page 1 always first. */
export function normalizeCuts(cuts: Iterable<Cut>, pages: number): Cut[] {
  const out: Cut[] = [];
  const list = [...cuts]
    .filter((c) => Number.isInteger(c.page) && c.page >= 1 && c.page <= pages && Number.isFinite(c.y))
    .map((c) => {
      // a cut at the very bottom of a page is the top of the next one
      if (c.y >= 1 - EDGE) return c.page < pages ? { ...c, page: c.page + 1, y: 0 } : null;
      return { ...c, y: c.y <= EDGE ? 0 : c.y };
    })
    .filter((c): c is Cut => c !== null)
    .sort(order);
  for (const c of list) {
    const last = out[out.length - 1];
    if (last && last.page === c.page && c.y - last.y < SAME_CUT) {
      // the same place: keep what's known about either (a hand-placed one wins)
      if (c.manual && !last.manual) out[out.length - 1] = { ...c, y: last.y === 0 ? 0 : c.y, title: c.title ?? last.title };
      else if (!last.title && c.title) last.title = c.title;
      continue;
    }
    out.push(c);
  }
  if (!out.length || out[0].page !== 1 || out[0].y !== 0) out.unshift({ page: 1, y: 0 });
  return out;
}

/** Page numbers only (cuts at the top of pages): the PDF splitter's first version, and bookmarks. */
export const cutsAt = (pages: Iterable<number>): Cut[] => [...pages].map((page) => ({ page, y: 0 }));

/** Pages are split by where each piece starts. Page 1 always starts one. */
export function normalizeStarts(starts: Iterable<number>, pages: number): number[] {
  return normalizeCuts(cutsAt(starts), pages).map((c) => c.page);
}

/** Adds a cut at the top of that page, or takes it away (except page 1's). Cuts inside pages stay as they are. */
export function toggleTop(cuts: Cut[], page: number, pages: number): Cut[] {
  if (page === 1) return normalizeCuts(cuts, pages);
  const has = cuts.some((c) => c.page === page && c.y === 0);
  return normalizeCuts(has ? cuts.filter((c) => !(c.page === page && c.y === 0)) : [...cuts, { page, y: 0, manual: true }], pages);
}

/** Adds a start on that page, or takes it away (except page 1). */
export function toggleStart(starts: number[], page: number, pages: number): number[] {
  return toggleTop(cutsAt(starts), page, pages).map((c) => c.page);
}

/** Adds a cut (placed by hand). */
export function addCut(cuts: Cut[], page: number, y: number, pages: number): Cut[] {
  return normalizeCuts([...cuts, { page, y, manual: true }], pages);
}

/** Takes the cut at this index away, joining its piece onto the one before. The first can't go. */
export function removeCut(cuts: Cut[], index: number, pages: number): Cut[] {
  if (index <= 0) return normalizeCuts(cuts, pages);
  return normalizeCuts(cuts.filter((_, i) => i !== index), pages);
}

/** Moves the cut at this index to another height on its page (the first can't move). */
export function moveCut(cuts: Cut[], index: number, y: number, pages: number): Cut[] {
  if (index <= 0 || !cuts[index]) return normalizeCuts(cuts, pages);
  const moved = { ...cuts[index], y: Math.min(1, Math.max(0, y)), manual: true, why: undefined };
  return normalizeCuts(cuts.map((c, i) => (i === index ? moved : c)), pages);
}

/**
 * Puts a new round of suggestions in place of the last round. Cuts placed by hand and the bookmarks' stay; a
 * suggestion in the same place as one of them adds its title and reason to it.
 */
export function mergeSuggestions(cuts: Cut[], suggested: Cut[], pages: number): Cut[] {
  const kept = cuts.filter((c) => c.manual || !c.why);
  const out = kept.map((c) => ({ ...c }));
  for (const s of suggested) {
    const same = out.find((c) => c.page === s.page && Math.abs(c.y - s.y) < SAME_CUT * 2);
    if (same) {
      same.why ??= s.why;
      same.title ??= s.title;
    } else out.push(s);
  }
  return normalizeCuts(out, pages);
}

const samePlace = (p: Part, c: Cut) => p.start === c.page && Math.abs(p.startY - c.y) < SAME_CUT;

/**
 * The parts for these cuts. A part keeps its keep box, and a title that was typed in, while it still starts in the
 * same place, so adding a cut further on doesn't wipe them. Other titles are `titleFor(its number, its cut)`, so
 * suggested names stay numbered in order.
 */
export function partsForCuts(cuts: Cut[], pages: number, old: Part[], titleFor: (n: number, cut: Cut) => string): Part[] {
  const c = normalizeCuts(cuts, pages);
  return c.map((cut, i) => {
    const prev = old.find((p) => samePlace(p, cut));
    const next = c[i + 1];
    // ends at the bottom of the page before the next cut, or partway down the next cut's page
    const [end, endY] = !next ? [pages, 1] : next.y === 0 ? [next.page - 1, 1] : [next.page, next.y];
    return {
      start: cut.page,
      startY: cut.y,
      end,
      endY,
      title: prev?.named ? prev.title : titleFor(i + 1, cut),
      keep: prev?.keep ?? true,
      named: prev?.named ?? false,
      ...(cut.why ? { why: cut.why } : {}),
    };
  });
}

/** The parts for pieces starting at the tops of these pages. */
export function partsFor(starts: number[], pages: number, old: Part[], titleFor: (n: number, start: number) => string): Part[] {
  return partsForCuts(cutsAt(starts), pages, old, (n, c) => titleFor(n, c.page));
}

/** The same clean-up as the PC's splitter: no characters Windows or Drive object to, no runs of spaces, not too long. */
export function sanitize(name: string): string {
  const cleaned = name
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[ .\-_]+|[ .\-_]+$/g, "");
  return cleaned ? cleaned.slice(0, 110) : "Untitled Piece";
}

/** "01 - Composer - Title.pdf", as the PC names them (no number added when the title already starts with one). */
export function fileName(n: number, title: string, composer = ""): string {
  const t = sanitize(title || `Piece ${n}`);
  const c = composer ? sanitize(composer) : "";
  const base = c && !t.toLowerCase().startsWith(c.toLowerCase()) ? `${c} - ${t}` : t;
  return /^\d+\s*[-_.]/.test(base) ? `${base}.pdf` : `${String(n).padStart(2, "0")} - ${base}.pdf`;
}

/** The file names for the kept parts, numbered by their place in the PDF, never two the same. */
export function fileNames(parts: Part[], composer = "", taken: Iterable<string> = []): string[] {
  const used = new Set([...taken].map((n) => n.toLowerCase()));
  const out: string[] = [];
  parts.forEach((p, i) => {
    if (!p.keep) return;
    const base = fileName(i + 1, p.title, composer);
    let name = base;
    for (let k = 2; used.has(name.toLowerCase()); k++) name = base.replace(/\.pdf$/, ` (${k}).pdf`);
    used.add(name.toLowerCase());
    out.push(name);
  });
  return out;
}

export const stemOf = (pdfName: string): string => pdfName.replace(/\.pdf$/i, "");

/** The folder the parts go in, inside the library's inbox/. */
export const splitFolder = (pdfName: string): string => `${sanitize(stemOf(pdfName))} (split)`;

/** A bookmark in the PDF (its outline): a title and the page it points at. */
export interface Bookmark {
  title: string;
  page: number;
}

/**
 * Starts suggested by the PDF's own bookmarks, when it has at least two pointing at different pages (an anthology
 * with a table of contents). Titles come along for the parts.
 */
export function fromBookmarks(marks: Bookmark[], pages: number): { starts: number[]; titles: Map<number, string> } | null {
  const titles = new Map<number, string>();
  for (const m of marks) if (m.page >= 1 && m.page <= pages && !titles.has(m.page)) titles.set(m.page, m.title.trim());
  if (titles.size < 2) return null;
  if (!titles.has(1)) titles.set(1, "");
  return { starts: normalizeStarts(titles.keys(), pages), titles };
}

/** The bookmarks' starts as cuts, with their titles. */
export function bookmarkCuts(marks: Bookmark[], pages: number): Cut[] | null {
  const got = fromBookmarks(marks, pages);
  return got && got.starts.map((page) => ({ page, y: 0, ...(got.titles.get(page) ? { title: got.titles.get(page) } : {}) }));
}

/** "p. 3–5", with "(lower part)" or "(upper part)" where the piece starts or ends partway down a page. */
export function pageRange(p: Part): string {
  const from = p.startY > 0;
  const to = p.endY < 1;
  if (p.start === p.end) return `p. ${p.start}${from && to ? " (middle)" : from ? " (lower part)" : to ? " (upper part)" : ""}`;
  return `p. ${p.start}${from ? " (lower part)" : ""}–${p.end}${to ? " (upper part)" : ""}`;
}
