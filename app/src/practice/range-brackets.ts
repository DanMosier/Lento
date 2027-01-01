/** The brackets on the score round the chosen measures: [ where they start, ] where they end. */
import type { OpenSheetMusicDisplay } from "opensheetmusicdisplay";
import { barBox, drawingOrigin } from "./bar-box";

export interface Range {
  from: number; // indexes on the page
  to: number;
  last: number; // the piece's last measure
  loop: boolean;
  pending: number | null; // a loop's first measure, held on the score, while its last one isn't chosen yet
}

/** The measures that get [ and ]. The whole piece has none, unless it loops. */
export function bracketBars({ from, to, last, loop, pending }: Range): [number | null, number | null] {
  if (pending !== null) return [pending, null];
  return loop || from > 0 || to < last ? [from, to] : [null, null];
}

/** Draws them. The same two elements are moved, as adding any makes the browser restyle every note (see next-bars.ts). */
export function drawBrackets(sheet: HTMLElement, osmd: OpenSheetMusicDisplay | null, range: Range | null): void {
  const bars = range ? bracketBars(range) : [null, null];
  let layer = sheet.querySelector<HTMLElement>(":scope > .range-brackets");
  if (!layer) {
    layer = document.createElement("div");
    layer.className = "range-brackets";
    layer.setAttribute("aria-hidden", "true");
    layer.append(document.createElement("span"), document.createElement("span"));
    sheet.append(layer);
  }
  const origin = osmd && bars[0] !== null ? drawingOrigin(sheet) : null;
  bars.forEach((bar, i) => {
    const e = layer.children[i] as HTMLElement;
    const box = origin && bar !== null ? barBox(osmd!, origin, bar) : null;
    e.hidden = !box;
    if (!box) return;
    e.dataset.bar = String(bar! + 1);
    // at the start of a line it goes before the staff, clear of the bar number and the clef
    const line = !i && (box.drawn === 0 || barBox(osmd!, origin!, box.drawn - 1)?.top !== box.top);
    e.style.left = `${line ? Math.max(0, box.left - 11) : box.left + (i ? box.width : 0)}px`;
    e.style.top = `${box.top}px`;
    e.style.height = `${box.height}px`;
  });
}
