/**
 * Highlights the bars coming up next while the score plays (or waits, in Wait mode), in the order they'll be played:
 * at a repeat, an ending or a D.C. that is wherever the music goes, not the next bar on the page.
 *
 * It runs on every frame of playback, so it only does any work when the music enters another bar.
 */
import type { OpenSheetMusicDisplay } from "opensheetmusicdisplay";
import { store } from "../core/app";

export const BARS_AHEAD = 4;

export const nextBarsOn = (): boolean => store.get<boolean>("nextBars") ?? false;
export const setNextBarsOn = (on: boolean): void => store.set("nextBars", on);

/** What is being played: its measures (indexes on the page) in order, and the beat each starts on. */
export interface Course {
  order: number[];
  starts: number[];
  loop: boolean; // after the last measure comes the first again
}

export interface NextBar {
  bar: number; // index on the page
  ahead: number; // 1 for the very next bar
  jump: boolean; // the music jumps to it from somewhere else on the page
}

/** The bars after the one at place `at` in the order. One that comes up twice is listed for the first time only. */
export function barsAhead({ order, loop }: Pick<Course, "order" | "loop">, at: number, count = BARS_AHEAD): NextBar[] {
  const out: NextBar[] = [];
  for (let ahead = 1; ahead <= count; ahead++) {
    const k = at + ahead;
    if (k >= order.length && !loop) break;
    const bar = order[k % order.length];
    if (!out.some((b) => b.bar === bar)) out.push({ bar, ahead, jump: bar !== order[(k - 1) % order.length] + 1 });
  }
  return out;
}

export class NextBars {
  private course: Course | null = null;
  private at = -1;
  private spans: HTMLElement[] = [];
  private origin: [number, number] | null = null; // where the drawing starts in the sheet: measured once, as that lays the page out

  constructor(
    private sheet: HTMLElement,
    private osmd: () => OpenSheetMusicDisplay | null,
  ) {}

  /** Starts on a new course (or none). Nothing is drawn until `moveTo`. */
  follow(course: Course | null): void {
    this.course = course;
    this.at = -1;
    this.origin = null;
    this.place([]);
  }

  /** The music is at `beat`, counted as in the course's `starts`. */
  moveTo(beat: number): void {
    const starts = this.course?.starts;
    if (!starts) return;
    let i = Math.max(0, this.at);
    if (beat < starts[i] - 1e-6) i = 0; // a loop went round
    while (i + 1 < starts.length && starts[i + 1] <= beat + 1e-6) i++;
    if (i === this.at) return;
    this.at = i;
    this.draw();
  }

  /** Draws the highlight for the bar the music is in. Call after the switch changes too. */
  draw(): void {
    this.place(this.course && this.at >= 0 && nextBarsOn() ? barsAhead(this.course, this.at) : []);
  }

  /**
   * The same few boxes are moved about, never added or removed: that would make the browser go over the style of
   * every note on the page, which stalls a long score on each bar (200 ms and more on a phone).
   */
  private boxes(): HTMLElement[] {
    if (!this.spans.length) {
      const layer = document.createElement("div");
      layer.className = "next-bars";
      layer.setAttribute("aria-hidden", "true");
      this.spans = Array.from({ length: BARS_AHEAD }, () => document.createElement("span"));
      for (const e of this.spans) [e.className, e.hidden] = ["next-bar", true];
      layer.append(...this.spans);
      this.sheet.append(layer);
    }
    return this.spans;
  }

  private place(bars: NextBar[]): void {
    const osmd = this.osmd();
    const rows = osmd?.GraphicSheet?.MeasureList;
    const svg = this.sheet.querySelector("svg");
    if (!bars.length || !osmd || !rows || !svg) {
      for (const e of this.spans) e.hidden = true;
      return;
    }
    const unit = 10 * osmd.zoom;
    if (!this.origin) {
      const c = this.sheet.getBoundingClientRect();
      const s = svg.getBoundingClientRect();
      this.origin = [s.left - c.left + this.sheet.scrollLeft, s.top - c.top + this.sheet.scrollTop];
    }
    const [ox, oy] = this.origin;
    const seen = new Set<number>();
    const free = [...this.boxes()];
    for (const { bar, ahead, jump } of bars) {
      let m = bar;
      while (m > 0 && !rows[m]?.some(Boolean)) m--; // inside a rest of several bars, which is drawn as one
      const staves = rows[m]?.filter(Boolean) ?? [];
      if (!staves.length || seen.has(m)) continue;
      seen.add(m);
      const top = staves[0].PositionAndShape;
      const bottom = staves[staves.length - 1].PositionAndShape;
      const e = free.shift()!;
      e.hidden = false;
      e.classList.toggle("jump", jump);
      e.dataset.ahead = String(ahead);
      e.dataset.bar = String(bar + 1);
      e.style.left = `${ox + top.AbsolutePosition.x * unit}px`;
      e.style.top = `${oy + (top.AbsolutePosition.y - 1.5) * unit}px`;
      e.style.width = `${top.Size.width * unit}px`;
      e.style.height = `${(bottom.AbsolutePosition.y - top.AbsolutePosition.y + 7) * unit}px`; // the staves and a little round them
    }
    for (const e of free) e.hidden = true;
  }
}
