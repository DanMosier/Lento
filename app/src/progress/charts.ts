/**
 * The two charts, drawn as SVG at the size they are shown. Pointing at, tapping or arrowing to a day tells `pick`,
 * which writes its numbers above the chart; the table under them has them all.
 */
const NS = "http://www.w3.org/2000/svg";

function svg(tag: string, attrs: Record<string, string | number>, text?: string): SVGElement {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text !== undefined) e.textContent = text;
  return e;
}

export interface Column {
  label: string; // under the axis
  values: (number | null)[]; // one per series
}

export interface ChartOptions {
  kind: "bars" | "lines";
  name: string; // for screen readers
  classes: string[]; // one per series: the color
  ends?: string[]; // the series' names, written at the end of their lines
  max: number;
  step: number; // between the axis lines
  tick: (v: number) => string;
  pick: (i: number | null) => void;
}

const H = 180;
const TOP = 10;
const BOTTOM = 24;
const LEFT = 46;

/** The axis's step and end for minutes: whole, familiar steps, about four of them. */
export function minuteScale(most: number): { max: number; step: number } {
  const step = [5, 10, 15, 30, 60, 120, 180, 300, 600, 1200, 3000, 6000].find((s) => most / s <= 4) ?? 12_000;
  return { step, max: Math.max(1, Math.ceil(most / step)) * step };
}

export function drawChart(box: HTMLElement, columns: Column[], o: ChartOptions): void {
  const width = Math.max(240, box.clientWidth);
  const right = o.ends ? 74 : 8;
  const plot = width - LEFT - right;
  const slot = plot / columns.length;
  const x = (i: number): number => LEFT + slot * (i + 0.5);
  const y = (v: number): number => TOP + (H - TOP - BOTTOM) * (1 - v / o.max);
  const root = svg("svg", { width, height: H, viewBox: `0 0 ${width} ${H}`, role: "img", tabindex: 0, "aria-label": o.name });

  for (let v = 0; v <= o.max; v += o.step) {
    root.append(svg("line", { x1: LEFT, x2: width - right, y1: y(v), y2: y(v), class: v ? "pg-grid" : "pg-base" }));
    root.append(svg("text", { x: LEFT - 8, y: y(v) + 4, class: "pg-tick", "text-anchor": "end" }, o.tick(v)));
  }
  const every = Math.ceil(columns.length / Math.max(1, Math.floor(plot / 64)));
  columns.forEach((c, i) => {
    if ((columns.length - 1 - i) % every === 0) {
      const edge = x(i) + 22 > width; // a label at the very end would be cut off
      root.append(svg("text", { x: edge ? width - 1 : x(i), y: H - 6, class: "pg-tick", "text-anchor": edge ? "end" : "middle" }, c.label));
    }
  });

  const cursor = svg("line", { y1: TOP, y2: H - BOTTOM, x1: 0, x2: 0, class: "pg-cursor", visibility: "hidden" });
  root.append(cursor);
  const marks: SVGElement[][] = columns.map(() => []);

  if (o.kind === "bars") {
    const w = Math.max(2, Math.min(24, slot - 2));
    columns.forEach((c, i) => {
      const v = c.values[0];
      if (!v) return;
      const top = Math.min(y(v), y(0) - 2);
      const r = Math.min(4, w / 2, y(0) - top);
      const l = x(i) - w / 2;
      const bar = svg("path", { class: `pg-bar ${o.classes[0]}`, d: `M${l} ${y(0)}V${top + r}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}V${y(0)}z` });
      marks[i].push(bar);
      root.append(bar);
    });
  } else {
    const ends: { at: number; text: string }[] = [];
    o.classes.forEach((cls, k) => {
      const points = columns.flatMap((c, i) => (c.values[k] === null ? [] : [{ i, v: c.values[k]! }]));
      if (points.length > 1) root.append(svg("path", { class: `pg-line ${cls}`, d: points.map((p, n) => `${n ? "L" : "M"}${x(p.i)} ${y(p.v)}`).join("") }));
      for (const p of points) {
        const dot = svg("circle", { class: `pg-dot ${cls}`, cx: x(p.i), cy: y(p.v), r: columns.length > 60 ? 3 : 4.5 });
        marks[p.i].push(dot);
        root.append(dot);
      }
      const last = points[points.length - 1];
      if (last && o.ends) ends.push({ at: y(last.v), text: `${o.ends[k]} ${last.v}%` });
    });
    // names that would run into each other are left to the legend and the numbers above
    if (ends.length < 2 || Math.abs(ends[0].at - ends[1].at) >= 14) for (const e of ends) root.append(svg("text", { x: width - right + 4, y: e.at + 4, class: "pg-end" }, e.text));
  }

  let at: number | null = null;
  const show = (i: number | null): void => {
    if (i === at) return;
    if (at !== null) for (const m of marks[at]) m.classList.remove("on");
    at = i;
    root.classList.toggle("picked", i !== null);
    cursor.setAttribute("visibility", i === null ? "hidden" : "visible");
    if (i !== null) {
      cursor.setAttribute("x1", String(x(i)));
      cursor.setAttribute("x2", String(x(i)));
      for (const m of marks[i]) m.classList.add("on");
    }
    o.pick(i);
  };
  const point = (e: PointerEvent): void => {
    const i = Math.floor((e.clientX - root.getBoundingClientRect().left - LEFT) / slot);
    show(Math.max(0, Math.min(columns.length - 1, i)));
  };
  root.addEventListener("pointermove", (e) => point(e as PointerEvent));
  root.addEventListener("pointerdown", (e) => point(e as PointerEvent));
  root.addEventListener("pointerleave", (e) => (e as PointerEvent).pointerType === "mouse" && show(null)); // a tapped day stays
  root.addEventListener("blur", () => show(null));
  root.addEventListener("keydown", (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[(e as KeyboardEvent).key];
    if (!step) return;
    e.preventDefault();
    show(Math.max(0, Math.min(columns.length - 1, (at ?? columns.length - (step > 0 ? 1 : 0)) + step)));
  });
  box.replaceChildren(root);
}
