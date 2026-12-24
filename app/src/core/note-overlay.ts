/** Draws the MusicXML's notes over a page of the PDF. One small drawing a page: its color is a style, so changing it costs nothing. */
import type { PageNotes } from "./pdf-follow/match-all";

const WIDE = 10000; // the drawing's own units across the page, as in pdf-follow/draw-notes.ts

const NS = "http://www.w3.org/2000/svg";

/** `shape` is the page's width over its height. */
export function noteDrawing({ spots, signs, lines }: PageNotes, shape: number): SVGSVGElement {
  const high = WIDE / shape;
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", "pdf-notes");
  svg.setAttribute("viewBox", `0 0 ${WIDE} ${high.toFixed(1)}`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  const d = { full: lines, signs, hollow: "", ring: "" };
  for (const s of spots) {
    const [x, y, sp] = [s.x * WIDE, s.y * high, s.size * WIDE * (s.small ? 0.65 : 1)];
    d[s.hollow ? "hollow" : "full"] += oval(x, y, sp * 0.62, sp * 0.45);
    if (!s.onPage) d.ring += oval(x, y, sp * 1.25, sp * 1.25);
  }
  for (const [kind, path] of Object.entries(d)) {
    if (!path) continue;
    const p = document.createElementNS(NS, "path");
    p.setAttribute("class", kind);
    p.setAttribute("d", path);
    svg.append(p);
  }
  svg.dataset.notes = String(spots.length);
  svg.dataset.missing = String(spots.filter((s) => !s.onPage).length);
  return svg;
}

/** A slightly tilted oval, like a note head (a circle when both radii are the same). */
const oval = (x: number, y: number, rx: number, ry: number): string => {
  const a = rx === ry ? 0 : -0.35;
  const [dx, dy] = [rx * Math.cos(a), rx * Math.sin(a)];
  const arc = `${rx.toFixed(0)} ${ry.toFixed(0)} ${((a * 180) / Math.PI).toFixed(0)} 0 1`;
  return `M${(x - dx).toFixed(0)} ${(y - dy).toFixed(0)}A${arc} ${(x + dx).toFixed(0)} ${(y + dy).toFixed(0)}A${arc} ${(x - dx).toFixed(0)} ${(y - dy).toFixed(0)}Z`;
};
