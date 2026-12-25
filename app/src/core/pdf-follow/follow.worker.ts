/** Finds the lines and barlines on page pictures, matches them to the score's bars, and finds its notes there, off the page. */
import { toGray } from "./staves";
import { readPage, type Line, type Strip } from "./barlines";
import { matchAll, spotsOn, tapOn, type Found } from "./match-all";
import type { Bar, BarPlace } from "./match";
import type { BarNotes } from "./score-notes";

/** First every page in order, then the bars, then the notes of a page at a time. `renote`: other notes in the same bars. `tap`: what is printed at a point of a page. */
export type Job = { page: number; rgba: ArrayBuffer; w: number; h: number } | { bars: Bar[]; notes: BarNotes } | { spots: number } | { renote: BarNotes } | { tap: number; x: number; y: number };

const lines: Line[] = [];
const strips: Strip[] = [];
let found: Found | null = null;

function work(job: Job): unknown {
  if ("rgba" in job) {
    for (const r of readPage(toGray(new Uint8ClampedArray(job.rgba), job.w, job.h), job.w, job.h, job.page)) {
      lines.push(r.line);
      strips.push(r.strip);
    }
    return null;
  }
  if ("spots" in job) return found ? spotsOn(found, job.spots) : { spots: [], rests: [], signs: "", lines: "" };
  if ("tap" in job) return found ? tapOn(found, lines, job.tap, job.x, job.y) : null;
  if ("renote" in job) {
    if (found) found.notes = job.renote;
    return null;
  }
  const places: (BarPlace | null)[] = matchAll(job.bars, job.notes, lines, strips);
  found = { places, notes: job.notes, strips };
  return places;
}

self.onmessage = (e: MessageEvent<Job>) => {
  try {
    self.postMessage({ out: work(e.data) });
  } catch (err) {
    self.postMessage({ error: (err as Error).message });
  }
};
