/** Finding bars on a page of music and matching them to the score, on drawn pages with known answers. */
import { describe, expect, it } from "vitest";
import { pageLines, readPage } from "../src/practice-beta/pdf-follow/barlines";
import { matchBars, type Bar } from "../src/practice-beta/pdf-follow/match";
import { scoreBars } from "../src/practice-beta/pdf-follow/score-bars";
import { matchAll, spotsOn } from "../src/practice-beta/pdf-follow/match-all";
import { WIDE } from "../src/practice-beta/pdf-follow/draw-notes";
import { scoreNotes } from "../src/practice-beta/pdf-follow/score-notes";
import { parseScore } from "../src/core/score";
import { restCounts } from "../src/practice-beta/rests";
import { followed } from "../src/practice-beta/pdf-follow/part-pages";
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
  /** A note head `step` lines and spaces above the staff's bottom line. */
  head(x: number, top: number, step: number): void {
    const y = top + 1 + 4 * SP - (step * SP) / 2;
    for (let j = -5; j <= 5; j++) for (let i = -7; i <= 7; i++) if ((i / 7) ** 2 + (j / 5) ** 2 <= 1) this.g[(y + j) * W + x + i] = 0;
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

describe("staff lines that bend, as on a scan", () => {
  it("still finds the barlines", () => {
    const p = new Page();
    const bars = [400, 700, 1000];
    p.staff(200, bars);
    const bent = new Page(); // up to 7 pixels lower in the middle
    for (let x = 0; x < W; x++) {
      const dy = Math.round(7 * Math.sin((Math.PI * x) / W));
      for (let y = 150; y < 350; y++) bent.g[(y + dy) * W + x] = p.g[y * W + x];
    }
    const sure = bent.lines()[0].strokes.filter((s) => s.doubt < 1).map((s) => Math.round(s.x * W));
    expect(sure).toHaveLength(4);
    bars.forEach((x, i) => expect(Math.abs(sure[i] - x - 1)).toBeLessThan(4));
  });
});

const score = (notes: string, clef = "<sign>F</sign><line>4</line>") =>
  new DOMParser().parseFromString(`<score-partwise><part id="P1"><measure number="1"><attributes><divisions>2</divisions><clef>${clef}</clef></attributes>${notes}</measure></part></score-partwise>`, "application/xml");
const n = (step: string, octave: number, more = "<type>quarter</type>") => `<note><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>2</duration>${more}</note>`;

describe("the MusicXML's notes on the page", () => {
  it("knows which line or space a note is on, whatever the clef", async () => {
    const at = async (doc: Document) => (await scoreNotes(doc)).bars[0].flatMap((o) => o.heads.map((h) => h.step));
    expect(await at(score(n("G", 2) + n("A", 3)))).toEqual([0, 8]); // bass clef: the bottom and top lines
    expect(await at(score(n("E", 4) + n("F", 5), "<sign>G</sign><line>2</line>"))).toEqual([0, 8]);
    expect(await at(score(n("C", 4), "<sign>C</sign><line>4</line>"))).toEqual([6]); // tenor clef: middle C on the fourth line
  });

  it("keeps chords together, voices in time order, and the printed accidentals", async () => {
    const { bars } = await scoreNotes(score(n("C", 3) + n("E", 3, "<chord/>".concat("<type>half</type><accidental>flat</accidental>")) + n("D", 3) + "<backup><duration>2</duration></backup>" + n("G", 2)));
    expect(bars[0].map((o) => o.heads.length)).toEqual([2, 2]);
    expect(bars[0][0].heads[1]).toMatchObject({ hollow: true, sign: "flat" });
  });

  /** Bars of quarter notes on one line, each note head where `heads` says: [x, step above the bottom line]. */
  const printed = (barlines: number[], heads: [number, number][]) => {
    const p = new Page();
    p.staff(200, barlines);
    for (const [x, step] of heads) p.head(x, 200, step);
    return readPage(p.g, W, H, 1);
  };
  const find = async (read: ReturnType<typeof printed>, doc: Document) => {
    const strips = read.map((r) => r.strip);
    const notes = await scoreNotes(doc);
    const places = matchAll(scoreBars(doc), notes, read.map((r) => r.line), strips);
    return { places, ...spotsOn({ places, notes, strips }, 1) };
  };

  it("puts each note on the printed head, and circles one the page doesn't have", async () => {
    const heads: [number, number][] = [[250, 1], [330, 4], [520, 3], [600, 6]]; // unevenly spaced
    const { spots } = await find(printed([], heads), score(n("A", 2) + n("D", 3) + n("C", 3) + n("A", 3))); // the last is printed as F
    expect(spots.map((s) => s.onPage)).toEqual([true, true, true, false]);
    heads.slice(0, 3).forEach(([x], i) => expect(Math.abs(spots[i].x * W - x)).toBeLessThan(4));
  });

  it("gives the signs a file leaves out: naturals and sharps the pitch needs, and beams in a file without any", async () => {
    const e = (step: string, alter: number) => `<note><pitch><step>${step}</step><alter>${alter}</alter><octave>3</octave></pitch><duration>1</duration><voice>1</voice><type>16th</type></note>`;
    const { bars } = await scoreNotes(score(`<attributes><divisions>4</divisions><key><fifths>1</fifths></key></attributes>${e("F", 1)}${e("F", 0)}${e("F", 0)}${e("C", 1)}`));
    const heads = bars[0].flatMap((o) => o.heads);
    expect(heads.map((h) => h.sign)).toEqual(["", "natural", "", "sharp"]);
    expect(heads.map((h) => h.chord.beams)).toEqual([["begin", "begin"], ["continue", "continue"], ["continue", "continue"], ["end", "end"]]);
  });

  it("pairs the ends of slurs and ties", async () => {
    const mark = (tag: string, type: string) => `<notations><${tag} type="${type}"${tag === "slur" ? ' placement="below"' : ""}/></notations>`;
    const { arcs } = await scoreNotes(score(n("C", 3, mark("slur", "start")) + n("D", 3, mark("tied", "start")) + n("D", 3, mark("tied", "stop") + mark("slur", "stop"))));
    expect(arcs.map((a) => [a.tie, a.from.step, a.to.step, a.above])).toEqual([[false, 3, 4, false], [true, 4, 4, null]]);
  });

  /** The corners of every shape in a drawing's path, in pixels of the test page. */
  const shapes = (path: string) => path.split("M").slice(1).map((d) => [...d.matchAll(/(-?\d+) (-?\d+)/g)].map((m) => [(+m[1] * W) / WIDE, (+m[2] * W) / WIDE]));
  const spread = (pts: number[][], i: 0 | 1) => [Math.min(...pts.map((p) => p[i])), Math.max(...pts.map((p) => p[i]))];

  it("draws stems and beams where the page has them", async () => {
    const p = new Page();
    p.staff(200, []);
    for (const x of [300, 380]) {
      p.head(x, 200, 3);
      p.rect(x + 6, 188, 2, 44);
    }
    p.rect(306, 188, 82, 6);
    const e = (beam: string) => `<note><pitch><step>C</step><octave>3</octave></pitch><duration>1</duration><voice>1</voice><type>eighth</type><beam number="1">${beam}</beam></note>`;
    const { lines } = await find(readPage(p.g, W, H, 1), score(e("begin") + e("end")));
    const all = shapes(lines);
    const stems = all.filter((q) => spread(q, 0)[1] - spread(q, 0)[0] < 4);
    const beams = all.filter((q) => spread(q, 0)[1] - spread(q, 0)[0] > 70);
    expect(stems.map((q) => Math.round(spread(q, 0)[0] / 10) * 10)).toEqual([310, 390]);
    expect(beams).toHaveLength(1);
    expect(Math.abs(spread(beams[0], 1)[0] - 188)).toBeLessThan(3);
  });

  it("draws a slur along the one on the page", async () => {
    const p = new Page();
    p.staff(200, []);
    p.head(300, 200, 4);
    p.head(500, 200, 4);
    for (let i = 0; i <= 190; i++) p.rect(305 + i, Math.round(185 - 4 * 24 * (i / 190) * (1 - i / 190)), 1, 3);
    const { lines } = await find(readPage(p.g, W, H, 1), score(n("D", 3, '<notations><slur type="start"/></notations>') + n("D", 3, '<notations><slur type="stop"/></notations>')));
    const slur = shapes(lines).find((q) => spread(q, 0)[1] - spread(q, 0)[0] > 150)!;
    expect(Math.abs(slur[0][1] - 186)).toBeLessThan(8);
    expect(spread(slur, 1)[0]).toBeLessThan(165); // its handles stand above the curve, which reaches 161
  });

  it("counts a clef change from where it stands, also for a voice written after it", async () => {
    const doc = score(n("G", 2) + "<attributes><clef><sign>C</sign><line>4</line></clef></attributes>" + n("C", 4) + "<backup><duration>4</duration></backup>" + n("B", 2) + n("E", 3));
    expect((await scoreNotes(doc)).bars[0].map((o) => o.heads.map((h) => h.step))).toEqual([[0, 2], [6, 1]]);
  });

  it("doesn't take ledger lines and a beam above a staff for another staff", () => {
    const p = new Page();
    p.staff(300, [700]);
    for (let i = 1; i <= 5; i++) p.rect(720, 300 - i * SP, 300, 2);
    expect(p.lines()).toHaveLength(1);
  });

  it("tells by the notes which line is the score's, when another would fit just as well", async () => {
    const mine = [[0, 1, 2, 3], [6, 4, 2, 0], [1, 5, 1, 5]];
    const other = [[7, 7, 7, 7], [3, 7, 6, 5], [6, 6, 2, 7]];
    const names = ["G2", "A2", "B2", "C3", "D3", "E3", "F3", "G3"];
    const doc = new DOMParser().parseFromString(
      `<score-partwise><part id="P1">${mine.map((bar, i) => `<measure number="${i + 1}">${i ? "" : "<attributes><divisions>2</divisions><clef><sign>F</sign><line>4</line></clef></attributes>"}${bar.map((s) => n(names[s][0], +names[s][1])).join("")}</measure>`).join("")}</part></score-partwise>`, "application/xml");
    for (const [top, bottom, line] of [[mine, other, 0], [other, mine, 1]] as const) {
      const p = new Page();
      for (const [at, bars] of [[200, top], [500, bottom]] as const) {
        p.staff(at, [540, 900]);
        bars.forEach((bar, b) => bar.forEach((s, k) => p.head([200, 600, 950][b] + k * 75, at, s)));
      }
      const { places } = await find(readPage(p.g, W, H, 1), doc);
      expect(places.map((b) => b?.sure && b.line)).toEqual([line, line, line]);
    }
  });
});

describe("counting rests", () => {
  it("counts through every run of full-bar rests, and not a bar a tied note sounds through", () => {
    const xml = (bars: string[]) => new DOMParser().parseFromString(`<score-partwise><part-list><score-part id="P1"><part-name>Cello</part-name></score-part></part-list><part id="P1">${bars.map((b, i) => `<measure number="${i + 1}">${i ? "" : "<attributes><divisions>1</divisions></attributes>"}${b}</measure>`).join("")}</part></score-partwise>`, "application/xml");
    const rest = '<note><rest measure="yes"/><duration>4</duration></note>';
    const whole = (tie = "") => `<note><pitch><step>C</step><octave>3</octave></pitch><duration>4</duration>${tie}</note>`;
    const s = parseScore(xml([rest, whole('<tie type="start"/>'), whole('<tie type="stop"/>'), rest, rest, rest, whole(), rest]));
    expect(restCounts(s)).toEqual(["1/1", "", "", "1/3", "2/3", "3/3", "", "1/1"]);
  });
});

describe("a PDF with a score and the player's own part", () => {
  const xml = (field: string) =>
    `<score-partwise><identification><miscellaneous>${field}</miscellaneous></identification><part-list><score-part id="P1"/><score-part id="P2"/></part-list>` +
    `<part id="P1"><measure number="1"><note><rest/><duration>4</duration></note></measure></part><part id="P2"><measure number="1"/></part></score-partwise>`;
  const read = (field: string) => followed(new DOMParser().parseFromString(xml(field), "text/xml"));

  it("follows the part's line on the part's pages", () => {
    const { doc, pages } = read('<miscellaneous-field name="lento-part-pages">1-3, 5</miscellaneous-field>');
    expect(pages).toEqual([1, 2, 3, 5]);
    expect(Array.from(doc.getElementsByTagName("part")).map((p) => p.getAttribute("id"))).toEqual(["P1"]);
    expect(scoreBars(doc)).toHaveLength(1);
  });

  it("follows every page of any other PDF", () => {
    const { doc, pages } = read("");
    expect(pages).toBeNull();
    expect(doc.getElementsByTagName("part")).toHaveLength(2);
  });
});
