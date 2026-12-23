/** Finds the lines and barlines on page pictures, and matches them to the score's bars, off the page. */
import { toGray } from "../staves";
import { pageLines, type Line } from "./barlines";
import { matchBars, type Bar } from "./match";

export type Job = { id: number; page: number; rgba: ArrayBuffer; w: number; h: number } | { id: number; bars: Bar[]; lines: Line[] };

self.onmessage = (e: MessageEvent<Job>) => {
  const job = e.data;
  try {
    const out = "rgba" in job ? pageLines(toGray(new Uint8ClampedArray(job.rgba), job.w, job.h), job.w, job.h, job.page) : matchBars(job.bars, job.lines);
    self.postMessage({ id: job.id, out });
  } catch (err) {
    self.postMessage({ id: job.id, error: (err as Error).message });
  }
};
