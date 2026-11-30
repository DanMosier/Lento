// @vitest-environment node
/**
 * Finding where pieces start, on pages drawn here pixel by pixel (the browser test in e2e/convert.spec.ts runs the same
 * on a real PDF drawn by pdf.js).
 */
import { describe, expect, it } from "vitest";
import { analyzePage, snapCut, suggestCuts, type PageLayout } from "../src/split/detect";
import { addCut, mergeSuggestions, moveCut, normalizeCuts, pageRange, partsForCuts, removeCut, toggleTop, type Cut } from "../src/split/plan";

const W = 800;
const H = 1040;

/** A page of sheet music: lines of music at these heights, some indented, a title block above some, and so on. */
function page(lines: { y: number; indent?: boolean; title?: boolean; final?: boolean; staves?: number }[], skew = 0): Uint8Array {
  const g = new Uint8Array(W * H).fill(255);
  const dot = (x: number, y: number) => {
    const yy = Math.round(y + (x - W / 2) * skew);
    if (x >= 0 && x < W && yy >= 0 && yy < H) g[yy * W + Math.round(x)] = 20;
  };
  const rect = (x0: number, y0: number, x1: number, y1: number) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) dot(x, y);
  };
  for (const l of lines) {
    const x0 = l.indent ? 110 : 50;
    const staves = l.staves ?? 1;
    for (let s = 0; s < staves; s++) {
      const top = l.y + s * 70;
      for (let k = 0; k < 5; k++) rect(x0, top + k * 8, 750, top + k * 8 + 1);
      for (let n = 0; n < 14; n++) rect(x0 + 30 + n * 42, top + ((n * 5) % 7) * 4, x0 + 38 + n * 42, top + ((n * 5) % 7) * 4 + 6); // notes
      if (l.final) {
        rect(738, top, 739, top + 33); // thin
        rect(743, top, 749, top + 33); // thick
      }
    }
    if (staves > 1) rect(x0, l.y, x0 + 2, l.y + (staves - 1) * 70 + 33); // the barline joining them
    if (l.title) rect(300, l.y - 70, 500, l.y - 46); // a title in big letters
  }
  return g;
}

const flat = (ys: number[], extra: Record<number, Partial<{ indent: boolean; title: boolean; final: boolean }>> = {}) =>
  ys.map((y, i) => ({ y, ...extra[i] }));

describe("reading a page of music", () => {
  it("finds each line of music, where it starts, and a final barline", () => {
    const l = analyzePage(page(flat([100, 200, 300], { 1: { final: true }, 2: { indent: true } })), W, H);
    expect(l.systems).toHaveLength(3);
    expect(l.systems[0].top).toBeCloseTo(100 / H, 2);
    expect(l.systems[0].bottom).toBeCloseTo(132 / H, 2);
    expect(l.systems[0].left).toBeCloseTo(50 / W, 2);
    expect(l.systems[2].left).toBeCloseTo(110 / W, 2);
    expect(l.systems.map((s) => s.finalBar)).toEqual([false, true, false]);
  });

  it("copes with a slightly crooked scan", () => {
    const l = analyzePage(page(flat([100, 220, 340, 460]), 0.006), W, H);
    expect(l.systems).toHaveLength(4);
  });

  it("joins staves tied by a barline into one line of music (cello and piano)", () => {
    const l = analyzePage(page([{ y: 80, staves: 3 }, { y: 360, staves: 3 }]), W, H);
    expect(l.systems.map((s) => s.staves)).toEqual([3, 3]);
  });

  it("places a cut in the clear space above a title, and snaps a tap there", () => {
    const l = analyzePage(page(flat([100, 200, 450], { 2: { title: true } })), W, H);
    const gap = l.gaps[2];
    expect(gap.header).toBeGreaterThan(1);
    expect(gap.cut * H).toBeGreaterThan(232);
    expect(gap.cut * H).toBeLessThan(380); // above the title, which starts at 380
    expect(snapCut(l, gap.cut + 0.03)).toBe(gap.cut);
    expect(snapCut(l, 0.01)).toBe(0);
    expect(snapCut(l, 0.12)).toBeCloseTo(l.gaps[1].cut, 5); // a tap on a line of music goes to the nearer gap
  });

  it("knows a page with no music (a title page) from an empty one", () => {
    const g = new Uint8Array(W * H).fill(255);
    expect(analyzePage(g, W, H)).toMatchObject({ systems: [], ink: false });
    for (let y = 300; y < 360; y++) for (let x = 200; x < 600; x++) g[y * W + x] = 0;
    expect(analyzePage(g, W, H)).toMatchObject({ systems: [], ink: true });
  });
});

describe("suggesting where pieces start", () => {
  const book = (): PageLayout[] => [
    analyzePage(page(flat([180, 290, 400, 510, 620, 730, 840], { 0: { indent: true, title: true } })), W, H),
    analyzePage(page(flat([60, 170, 280, 520, 630, 740, 850], { 2: { final: true }, 3: { indent: true, title: true } })), W, H),
    analyzePage(page(flat([60, 170, 280, 390, 500, 610, 720, 830], { 7: { final: true } })), W, H),
    analyzePage(page(flat([180, 290, 400, 510, 620, 730, 840], { 0: { indent: true, title: true } })), W, H),
    analyzePage(page(flat([60, 170, 280, 390, 500, 610, 720, 830])), W, H),
  ];

  it("finds a new piece inside a page and at the top of one, and nothing in the middle of a piece", () => {
    const found = suggestCuts(book());
    expect(found.map((f) => [f.page, f.y === 0 ? 0 : "mid"])).toEqual([
      [2, "mid"],
      [4, 0],
    ]);
    expect(found[0].why).toContain("first line indented");
    expect(found[0].why).toContain("final barline before it");
    expect(found[0].y * H).toBeGreaterThan(312);
    expect(found[0].y * H).toBeLessThan(450);
  });

  it("an indented line alone, or a title alone, isn't enough", () => {
    const pages = book();
    pages[4] = analyzePage(page(flat([60, 170, 280, 390, 500], { 3: { indent: true } })), W, H);
    expect(suggestCuts(pages).map((f) => f.page)).toEqual([2, 4]);
  });

  it("starts a piece on the title page before its music", () => {
    const g = new Uint8Array(W * H).fill(255);
    for (let y = 300; y < 360; y++) for (let x = 200; x < 600; x++) g[y * W + x] = 0;
    const pages = book();
    pages.splice(3, 0, analyzePage(g, W, H));
    expect(suggestCuts(pages).map((f) => f.page)).toEqual([2, 4]);
    expect(suggestCuts(pages)[1].why).toContain("title page");
  });

  it("uses large text in the PDF as the title", () => {
    const pages = book();
    const g = page(flat([100, 210, 470], { 2: { indent: true, title: true } }));
    pages[4] = analyzePage(g, W, H, [
      { str: "Gigue", x: 0.4, y: 400 / H, size: 0.03 },
      { str: "dolce", x: 0.2, y: 150 / H, size: 0.012 },
      { str: "cresc.", x: 0.2, y: 260 / H, size: 0.012 },
    ]);
    const last = suggestCuts(pages).find((f) => f.page === 5);
    expect(last?.title).toBe("Gigue");
    expect(last?.why).toContain("tempo or movement name");
  });
});

describe("cuts inside pages", () => {
  const title = (n: number) => `Piece ${n}`;

  it("keeps cuts in order, one per place, with the top of page 1 first", () => {
    expect(normalizeCuts([{ page: 3, y: 0.5 }, { page: 2, y: 0 }, { page: 3, y: 0.51 }, { page: 9, y: 0 }, { page: 2, y: 0.995 }], 5)).toEqual([
      { page: 1, y: 0 },
      { page: 2, y: 0 },
      { page: 3, y: 0 }, // the bottom of page 2 is the top of page 3
      { page: 3, y: 0.5 },
    ]);
  });

  it("makes pieces that start and end partway down pages", () => {
    const parts = partsForCuts([{ page: 2, y: 0.4 }, { page: 4, y: 0 }, { page: 4, y: 0.7 }], 5, [], (n) => title(n));
    expect(parts.map((p) => [p.start, p.startY, p.end, p.endY])).toEqual([
      [1, 0, 2, 0.4],
      [2, 0.4, 3, 1],
      [4, 0, 4, 0.7],
      [4, 0.7, 5, 1],
    ]);
    expect(parts.map(pageRange)).toEqual(["p. 1–2 (upper part)", "p. 2 (lower part)–3", "p. 4 (upper part)", "p. 4 (lower part)–5"]);
    expect(pageRange({ ...parts[0], start: 3, end: 3, startY: 0.2, endY: 0.6 })).toBe("p. 3 (middle)");
  });

  it("adds, moves and removes cuts, never the first", () => {
    let c: Cut[] = [{ page: 1, y: 0 }];
    c = addCut(c, 2, 0.5, 4);
    c = toggleTop(c, 3, 4);
    expect(c.map((x) => [x.page, x.y])).toEqual([[1, 0], [2, 0.5], [3, 0]]);
    c = moveCut(c, 1, 0.3, 4);
    expect(c[1]).toMatchObject({ page: 2, y: 0.3, manual: true });
    expect(moveCut(c, 0, 0.5, 4)[0]).toEqual({ page: 1, y: 0 });
    expect(removeCut(c, 0, 4)).toHaveLength(3);
    expect(removeCut(c, 1, 4).map((x) => x.page)).toEqual([1, 3]);
    expect(toggleTop(c, 3, 4)).toHaveLength(2);
  });

  it("a new round of suggestions replaces the last round, but not cuts made by hand or bookmarks", () => {
    const cuts: Cut[] = [{ page: 1, y: 0 }, { page: 2, y: 0, title: "Bookmark" }, { page: 3, y: 0.5, why: "old" }, { page: 4, y: 0.2, manual: true }];
    const merged = mergeSuggestions(cuts, [{ page: 2, y: 0, why: "title at the top", title: "Found" }, { page: 5, y: 0, why: "new" }], 6);
    expect(merged.map((c) => [c.page, c.y, c.title, c.why])).toEqual([
      [1, 0, undefined, undefined],
      [2, 0, "Bookmark", "title at the top"],
      [4, 0.2, undefined, undefined],
      [5, 0, undefined, "new"],
    ]);
    expect(cuts[1].why).toBeUndefined(); // the old list isn't changed
  });
});
