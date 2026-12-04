// @vitest-environment node
/** "Find PDFs to split": reading the PC's scan results and choosing what to show. */
import { describe, expect, it } from "vitest";
import { countByKind, describe as line, openSuggestions, parseScan, progressText } from "../src/convert/split-scan";
import { emptySplit, setSplit } from "../src/convert/split-list";

const raw = {
  format: "lento-split-scan",
  version: 1,
  state: "scanning",
  at: "2026-12-04T01:00:00+00:00",
  total: 2818,
  checked: 340,
  files: {
    "a_one/a_one__score.pdf": { size: 1, mtime: 1, pages: 2, pieces: 1, kind: "one", cuts: [] },
    "b_sonata/b_sonata__score.pdf": { pages: 20, pieces: 3, kind: "pieces", cuts: [{ page: 7, y: 0.41, why: "first line indented" }, { page: 16, y: 0 }] },
    "c_mazurka/c_mazurka__score.pdf": { pages: 8, pieces: 2, kind: "parts", cuts: [{ page: 7, y: 0 }] },
    "d_12-studies/d_12-studies__score.pdf": { pages: 17, pieces: 10, kind: "set", cuts: [{ page: 2, y: 0, title: "No. 2" }] },
    "e_broken/e_broken__score.pdf": { pages: 0, pieces: 1, error: "couldn't open it" },
    "f_odd/f_odd__score.pdf": { pages: 4, pieces: 2, kind: "something new", cuts: [{ page: "x" }, { page: 3, y: 0 }] },
    nonsense: { pieces: 4 },
  },
};

describe("the PC's scan", () => {
  it("keeps only PDFs worth splitting, most likely first", () => {
    const s = parseScan(raw)!;
    expect(s).toMatchObject({ state: "scanning", total: 2818, checked: 340 });
    expect(s.items.map((i) => [i.piece, i.kind])).toEqual([
      ["d_12-studies", "set"],
      ["c_mazurka", "parts"],
      ["b_sonata", "pieces"],
      ["f_odd", "pieces"],
    ]);
    expect(s.items[0].cuts).toEqual([{ page: 2, y: 0, title: "No. 2" }]);
    expect(s.items[3].cuts).toEqual([{ page: 3, y: 0 }]);
  });

  it("ignores anything that isn't a scan", () => {
    expect(parseScan(null)).toBeNull();
    expect(parseScan({ format: "lento-split", entries: {} })).toBeNull();
    expect(parseScan({ format: "lento-split-scan" })).toBeNull();
    expect(parseScan({ format: "lento-split-scan", files: {}, state: "weird" })).toMatchObject({ state: "idle", items: [] });
  });

  it("leaves out what's already on the To split list, flagged, done or skipped", () => {
    const s = parseScan(raw)!;
    let l = setSplit(emptySplit(), "c_mazurka", "c_mazurka__score.pdf", "Mazurka", "flagged");
    l = setSplit(l, "b_sonata", "b_sonata__score.pdf", "Sonata", "off");
    const open = openSuggestions(s, l);
    expect(open.map((i) => i.piece)).toEqual(["d_12-studies", "f_odd"]);
    expect(countByKind(open)).toEqual({ all: 2, set: 1, parts: 0, pieces: 1 });
    expect(openSuggestions(null, l)).toEqual([]);
  });

  it("says what it found and how far the PC has got", () => {
    const s = parseScan(raw)!;
    expect(line(s.items[2])).toBe("3 pieces in 20 pages · new piece on p. 7 (partway), 16");
    expect(line(s.items[1])).toBe("a score and a part in 8 pages · new piece on p. 7");
    expect(progressText(s, false, 4)).toBe("Scanning on your PC: 340 of 2,818 PDFs checked. 4 to look at.");
    expect(progressText({ ...s, state: "done", checked: 2818 }, false, 0)).toBe("2,818 PDFs checked. Nothing left to look at.");
    expect(progressText({ ...s, state: "stopped" }, false, 1)).toBe("Stopped: 340 of 2,818 PDFs checked. 1 to look at.");
    expect(progressText(null, false, 0)).toMatch(/hasn't scanned/);
    expect(progressText(null, true, 0)).toMatch(/Asked your PC/);
  });
});
