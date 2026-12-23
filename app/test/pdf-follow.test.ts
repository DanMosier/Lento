/** Finding bars on a page of music and matching them to the score, on drawn pages with known answers. */
import { describe, expect, it } from "vitest";
import { pageLines } from "../src/practice-beta/pdf-follow/barlines";
import { matchBars, type Bar } from "../src/practice-beta/pdf-follow/match";
import { scoreBars } from "../src/practice-beta/pdf-follow/score-bars";
import { barAt, spotAt } from "../src/practice-beta/pdf-sheet";

const W = 1400;
const H = 1800;
const SP = 12; // between staff lines
const LEFT = 100;
const RIGHT = 1300;

class Page {
  g = new Uint8Array(W * H).fill(255);
  rect(x: number, y: number, w: number, h: number): void {
    for (let j = y; j < y + h; j++) this.g.fill(0, j * W + x, j * W + x + w);
  }
  staff(top: number, bars: number[]): void {
    for (let i = 0; i < 5; i++) this.rect(LEFT, top + i * SP, RIGHT - LEFT, 2);
    for (const x of [...bars, RIGHT - 3]) this.rect(x, top, 3, 4 * SP + 2);
  }
  /** A quarter note whose stem spans the staff, as a stem on a scan can. */
  note(x: number, top: number): void {
    this.rect(x, top, 2, 4 * SP + 2);
    for (let j = -5; j <= 5; j++) for (let i = -7; i <= 7; i++) if ((i / 7) ** 2 + (j / 5) ** 2 <= 1) this.g[(top + 3 * SP + 6 + j) * W + x - 7 + i] = 0;
  }
  lines() {
    return pageLines(this.g, W, H, 1);
  }
}

const bar = (weight = 5, newLine = false, rest = false): Bar => ({ weight, newLine, rest });

describe("bars on a page", () => {
  it("finds the lines of music and their barlines", () => {
    const p = new Page();
    p.staff(200, [400, 700, 1000]);
    p.staff(400, [500, 900]);
    const lines = p.lines();
    expect(lines).toHaveLength(2);
    expect(lines.map((l) => l.strokes.filter((s) => s.doubt < 1).length)).toEqual([4, 3]);
    expect(lines[0].strokes[0].x * W).toBeCloseTo(401, -1);
  });

  it("doubts a stem with a note head on it", () => {
    const p = new Page();
    p.staff(200, [700]);
    p.note(420, 200);
    const near = p.lines()[0].strokes.filter((s) => Math.abs(s.x * W - 420) < 15);
    for (const s of near) expect(s.doubt).toBeGreaterThan(1);
  });

  it("matches bars to boxes, line by line", () => {
    const p = new Page();
    p.staff(200, [400, 700, 1000]);
    p.staff(400, [500, 900]);
    const bars = [bar(5, true), bar(), bar(), bar(), bar(6, true), bar(6), bar(6)];
    const at = matchBars(bars, p.lines());
    expect(at.map((b) => b?.line)).toEqual([0, 0, 0, 0, 1, 1, 1]);
    expect(at.every((b) => b?.sure)).toBe(true);
    expect(at[1]!.left * W).toBeCloseTo(401, -1);
    expect(at[1]!.right * W).toBeCloseTo(701, -1);
    expect(at[0]!.lead).toBeGreaterThan(0); // the clef
    expect(at[1]!.lead).toBe(0);
  });

  it("gives several bars' rest printed as one bar the same box", () => {
    const p = new Page();
    p.staff(200, [450, 700, 1000]);
    p.staff(400, [450, 700, 1000]);
    const bars = [bar(5, true), bar(2.4, false, true), bar(2.4, false, true), bar(2.4, false, true), bar(), bar(), bar(5, true), bar(), bar(), bar()];
    const at = matchBars(bars, p.lines());
    expect(at.slice(1, 4).map((b) => [b?.first, b?.count])).toEqual([[1, 3], [1, 3], [1, 3]]);
  });

  it("gives up on a page with no music", () => {
    expect(matchBars([bar()], new Page().lines())).toEqual([]);
  });

  it("reads each bar's room and rests from the MusicXML", () => {
    const n = (d: number) => `<note><pitch><step>C</step><octave>3</octave></pitch><duration>${d}</duration></note>`;
    const xml = `<score-partwise><part id="P1"><measure number="1"><attributes><divisions>2</divisions></attributes>${n(1).repeat(8)}</measure>
      <measure number="2"><print new-system="yes"/><note><rest measure="yes"/><duration>8</duration></note></measure><measure number="3">${n(8)}</measure></part></score-partwise>`;
    const [a, b, c] = scoreBars(new DOMParser().parseFromString(xml, "application/xml"));
    expect(a.weight).toBeGreaterThan(c.weight);
    expect([a.rest, b.rest, c.rest]).toEqual([false, true, false]);
    expect([a.newLine, b.newLine, c.newLine]).toEqual([true, true, false]);
  });
});

describe("the highlight", () => {
  const box = { page: 1, top: 0.1, bottom: 0.14, sure: true, line: 0, first: 0, count: 1, lead: 0 };
  const places = [
    { ...box, left: 0.1, right: 0.4, lead: 0.1 },
    { ...box, left: 0.4, right: 0.8, first: 1, count: 2 },
    { ...box, left: 0.4, right: 0.8, first: 1, count: 2 },
    { ...box, left: 0.1, right: 0.9, top: 0.2, bottom: 0.24, sure: false, line: 1, first: 3 },
    { ...box, left: 0.1, right: 0.9, top: 0.2, bottom: 0.24, sure: false, line: 1, first: 4 },
    null,
  ];
  const starts = [0, 4, 8, 12, 16, 20];
  const x = (beat: number) => spotAt(places, starts, 24, beat)?.x;

  it("moves through a bar, and through all of a multi-bar rest", () => {
    expect(x(0)).toBeCloseTo(0.2);
    expect(x(2)).toBeCloseTo(0.3);
    expect(x(8)).toBeCloseTo(0.6);
  });
  it("shows only the line where the bar isn't sure, and nothing where the bar isn't on the PDF", () => {
    expect(x(13)).toBeNull();
    expect(spotAt(places, starts, 24, 21)).toBeNull();
  });
  it("finds the bar under a tap", () => {
    expect(barAt(places, 1, 0.3, 0.12)).toBe(0);
    expect(barAt(places, 1, 0.6, 0.15)).toBe(1);
    expect(barAt(places, 1, 0.8, 0.22)).toBe(4);
    expect(barAt(places, 1, 0.5, 0.6)).toBeNull();
    expect(barAt(places, 2, 0.5, 0.12)).toBeNull();
  });
});
