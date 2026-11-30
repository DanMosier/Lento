/**
 * Measures page pictures for the splitter's suggestions (detect.ts), off the page so the app stays responsive while
 * a long book is read.
 */
import { analyzePage, toGray, type TextBit } from "./detect";

interface Job {
  id: number;
  rgba: ArrayBuffer;
  w: number;
  h: number;
  text: TextBit[];
}

self.onmessage = (e: MessageEvent<Job>) => {
  const { id, rgba, w, h, text } = e.data;
  try {
    self.postMessage({ id, layout: analyzePage(toGray(new Uint8ClampedArray(rgba), w, h), w, h, text) });
  } catch (err) {
    self.postMessage({ id, error: (err as Error).message });
  }
};
