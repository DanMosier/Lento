/** The Dynamics section of the take feedback: what came through, what didn't, and a line of how loud you played. */
import type { Score } from "../core/score";
import type { Check, Dynamics } from "./dynamics";

const SVG = "http://www.w3.org/2000/svg";
const HEIGHT = 150;
const [TOP, BOTTOM] = [24, 126]; // of the loudness line; marks sit above it, measure numbers below
const LEFT = 8;

function svg(tag: string, attrs: Record<string, string | number>, text?: string): SVGElement {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text !== undefined) e.textContent = text;
  return e;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

/** Loudness over the take, with the marked passages' typical levels, the crescendos and the measure numbers. */
function chart(d: Dynamics, score: Score, width: number): SVGElement {
  const start = d.points[0].beat;
  const beats = Math.max(1, d.points[d.points.length - 1].beat - start);
  const sorted = d.points.map((p) => p.db).sort((a, b) => a - b);
  const high = sorted[sorted.length - 1] + 1;
  const low = Math.min(sorted[Math.floor(sorted.length * 0.02)] - 1, high - 12); // an even take still looks even
  const w = Math.round(Math.max(width, LEFT * 2 + beats * 7));
  const x = (beat: number): number => +(LEFT + ((beat - start) / beats) * (w - LEFT * 2)).toFixed(1);
  const y = (db: number): number => +(BOTTOM - (Math.max(0, db - low) / (high - low)) * (BOTTOM - TOP)).toFixed(1);
  const s = svg("svg", { width: w, height: HEIGHT, viewBox: `0 0 ${w} ${HEIGHT}`, role: "img", "aria-label": `How loud you played. ${d.headline}` });

  let bar = -1;
  let labelled = -Infinity;
  for (const p of d.points) {
    if (p.measureIndex === bar) continue;
    bar = p.measureIndex;
    const at = x(p.beat);
    s.append(svg("line", { x1: at, x2: at, y1: TOP, y2: BOTTOM, class: "dyn-bar" }));
    if (at - labelled < 30 || at > w - 16) continue;
    s.append(svg("text", { x: at, y: HEIGHT - 8, class: "dyn-num" }, score.measures[bar].replace(/^.* m\. /, "")));
    labelled = at;
  }
  for (const h of d.swells) {
    const [a, b] = [x(h.from), Math.max(x(h.to), x(h.from) + 8)];
    const [tip, wide] = h.up ? [a, b] : [b, a];
    s.append(svg("rect", { x: a, y: TOP, width: b - a, height: BOTTOM - TOP, class: "dyn-swell" }), svg("path", { d: `M${wide} 8L${tip} 13L${wide} 18`, class: "dyn-pin" }));
  }
  for (const p of d.passages) {
    s.append(svg("line", { x1: x(p.from), x2: x(p.to), y1: y(p.db), y2: y(p.db), class: "dyn-level" }));
    s.append(svg("text", { x: x(p.from), y: 17, class: "dyn-mark" }, p.text));
  }
  let path = "";
  d.points.forEach((p, i) => (path += `${i && p.beat - d.points[i - 1].beat < 1.6 ? "L" : "M"}${x(p.beat)} ${y(p.db)}`));
  s.append(svg("path", { d: path, class: "dyn-line" }));
  return s;
}

/** `width`: the room there is, in pixels; a long take's line is wider and scrolls sideways. */
export function dynamicsSection(d: Dynamics, caveats: string[], score: Score, width: number, loop: (from: number, to: number) => void): HTMLElement {
  const box = el("details", undefined, "dyn");
  box.open = true;
  box.append(el("summary", "Dynamics"), el("p", d.headline, "dyn-head"));
  const row = (c: Check): HTMLLIElement => {
    const li = el("li", c.text);
    if (c.ok) return li;
    const b = el("button", "Loop it");
    b.type = "button";
    b.addEventListener("click", () => loop(c.fromMeasure, c.toMeasure));
    li.append(b);
    return li;
  };
  const list = (checks: Check[], cls: string): HTMLUListElement => {
    const ul = el("ul", undefined, cls);
    ul.append(...checks.map(row));
    return ul;
  };
  const [weak, good] = [d.checks.filter((c) => !c.ok), d.checks.filter((c) => c.ok)];
  if (weak.length) box.append(list(weak, "spots"));
  if (good.length) {
    const more = el("details");
    more.append(el("summary", good.length === 1 ? "The one that came through" : `The ${good.length} that came through`), list(good, "lines"));
    box.append(more);
  }
  const scroll = el("div", undefined, "dyn-scroll");
  scroll.tabIndex = 0;
  scroll.append(chart(d, score, width));
  box.append(scroll);
  const key = "Higher is louder, compared with the rest of this take only.";
  box.append(el("p", d.passages.length ? `${key} The dashed lines are each marked passage's typical level.` : key, "hint"));
  for (const t of [...caveats, ...d.notes]) box.append(el("p", t, "hint"));
  if (d.checks.length) box.append(el("p", "10 dB sounds about twice as loud. This is a guide and doesn't change your accuracy score.", "hint"));
  return box;
}
