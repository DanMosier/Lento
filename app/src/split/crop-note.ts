/**
 * "Crop score area": which parts of a PDF's pages the converter reads, saved as a small note beside the PDF
 * (`<pdf stem>.crop.json`). The PDF itself is never changed: the PC reads a temporary copy holding only these parts
 * (lento_convertpdf/crop.py, which reads the same note). Chosen in the splitter's page view, in its crop mode
 * (split/ui.ts): cut the pages into sections, then untick the ones to skip. Pure functions, tested on their own.
 */
import { normalizeCuts, type Cut, type Part } from "./plan";

/** A stretch to read: from `startY` of the way down page `start` to `endY` of the way down page `end` (pages from 1). */
export interface CropSpan {
  start: number;
  startY: number;
  end: number;
  endY: number;
}

export interface CropNote {
  format: "lento-crop";
  version: 1;
  status: "set" | "cleared";
  at: string;
  pages?: number;
  keep?: CropSpan[];
}

export const cropName = (pdfName: string): string => `${pdfName.replace(/\.pdf$/i, "")}.crop.json`;

const at = (page: number, y: number) => page + Math.min(0.999, y); // a place in the PDF, comparable

/**
 * The note for these sections, joining kept sections that follow on from each other. Null when everything is kept
 * (nothing to crop) or nothing is.
 */
export function noteFor(parts: Part[], pages: number, when = new Date()): CropNote | null {
  const keep: CropSpan[] = [];
  for (const p of parts) {
    if (!p.keep) continue;
    const last = keep[keep.length - 1];
    const joins = last && (at(last.end, last.endY) === at(p.start, p.startY) || (last.endY >= 1 && p.startY === 0 && p.start === last.end + 1));
    if (joins) Object.assign(last, { end: p.end, endY: p.endY });
    else keep.push({ start: p.start, startY: round(p.startY), end: p.end, endY: round(p.endY) });
  }
  if (!keep.length) return null;
  if (keep.length === 1 && keep[0].start === 1 && keep[0].startY === 0 && keep[0].end === pages && keep[0].endY >= 1) return null;
  return { format: "lento-crop", version: 1, status: "set", at: when.toISOString(), pages, keep };
}

export const clearedNote = (when = new Date()): CropNote => ({ format: "lento-crop", version: 1, status: "cleared", at: when.toISOString() });

const round = (y: number) => Math.round(y * 10000) / 10000;

/** A saved note's spans, when it is set and keeps something. */
export function spansOf(note: unknown): CropSpan[] | null {
  const n = note as Partial<CropNote> | null;
  if (!n || n.status !== "set" || !Array.isArray(n.keep)) return null;
  const ok = n.keep.filter((s) => s && Number.isInteger(s.start) && Number.isInteger(s.end) && Number.isFinite(s.startY) && Number.isFinite(s.endY));
  return ok.length ? ok : null;
}

/** The cuts that bring a saved note back as sections: one where each kept stretch starts and one where it ends. */
export function cutsFor(spans: CropSpan[], pages: number): Cut[] {
  const cuts: Cut[] = [];
  for (const s of spans) {
    cuts.push({ page: s.start, y: s.startY, manual: true });
    if (s.endY < 1) cuts.push({ page: s.end, y: s.endY, manual: true });
    else if (s.end < pages) cuts.push({ page: s.end + 1, y: 0, manual: true });
  }
  return normalizeCuts(cuts, pages);
}

/** Is this section inside one of the kept stretches? */
export function keptBy(spans: CropSpan[], p: Part): boolean {
  const from = at(p.start, p.startY);
  return spans.some((s) => from >= at(s.start, s.startY) - 0.02 && from < at(s.end, s.endY) - 0.005);
}

const ranges = (nums: number[]): string => {
  const runs: [number, number][] = [];
  for (const n of nums) {
    const last = runs[runs.length - 1];
    if (last && n === last[1] + 1) last[1] = n;
    else runs.push([n, n]);
  }
  return runs.map(([a, b]) => (a === b ? String(a) : `${a}-${b}`)).join(", ");
};

/** "pages 2-3 of 6 (part of page 2)": the same words as the PC uses (crop.py describe), for the lists and details. */
export function describeCrop(spans: CropSpan[], pages: number): string {
  const all = new Set<number>();
  const partly = new Set<number>();
  for (const s of spans)
    for (let p = Math.max(1, s.start); p <= Math.min(pages, s.end); p++) {
      const top = p === s.start ? s.startY : 0;
      const bottom = p === s.end ? s.endY : 1;
      if (bottom - top < 0.01) continue;
      all.add(p);
      if (top > 0 || bottom < 1) partly.add(p);
    }
  if (!all.size) return "nothing kept";
  const nums = [...all].sort((a, b) => a - b);
  const part = [...partly].sort((a, b) => a - b);
  return (
    `page${nums.length > 1 ? "s" : ""} ${ranges(nums)} of ${pages}` +
    (part.length ? ` (part of page${part.length > 1 ? "s" : ""} ${ranges(part)})` : "")
  );
}

/** The stretches of a page that are kept, from the top down, in fractions of its height. */
export function keptOn(spans: CropSpan[], page: number): [top: number, bottom: number][] {
  return spans
    .filter((s) => page >= s.start && page <= s.end)
    .map((s): [number, number] => [page === s.start ? s.startY : 0, page === s.end ? s.endY : 1])
    .filter(([top, bottom]) => bottom > top)
    .sort((a, b) => a[0] - b[0]);
}
