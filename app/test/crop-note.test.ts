import { describe, expect, it } from "vitest";
import { cropName, cutsFor, describeCrop, keptBy, noteFor, spansOf, type CropSpan } from "../src/split/crop-note";
import { partsForCuts, type Cut } from "../src/split/plan";

const parts = (cuts: Cut[], pages: number, keep: boolean[]) =>
  partsForCuts(cuts, pages, [], (n) => `S${n}`).map((p, i) => ({ ...p, keep: keep[i] ?? true }));

describe("crop note", () => {
  it("is named after the PDF", () => {
    expect(cropName("bach__suite.pdf")).toBe("bach__suite.crop.json");
  });

  it("keeps the ticked sections, joining ones that follow on", () => {
    const p = parts([{ page: 1, y: 0 }, { page: 2, y: 0.4 }, { page: 3, y: 0 }, { page: 5, y: 0.5 }], 6, [false, true, true, false]);
    const note = noteFor(p, 6, new Date("2026-12-14T00:00:00Z"))!;
    expect(note.status).toBe("set");
    expect(note.pages).toBe(6);
    expect(note.keep).toEqual([{ start: 2, startY: 0.4, end: 5, endY: 0.5 }]);
    expect(describeCrop(note.keep!, 6)).toBe("pages 2-5 of 6 (part of pages 2, 5)");
  });

  it("skipping a middle stretch keeps two spans", () => {
    const p = parts([{ page: 1, y: 0 }, { page: 2, y: 0.3 }, { page: 2, y: 0.7 }], 3, [true, false, true]);
    expect(noteFor(p, 3)!.keep).toEqual([
      { start: 1, startY: 0, end: 2, endY: 0.3 },
      { start: 2, startY: 0.7, end: 3, endY: 1 },
    ]);
  });

  it("has nothing to crop when everything or nothing is ticked", () => {
    const cuts = [{ page: 1, y: 0 }, { page: 3, y: 0 }];
    expect(noteFor(parts(cuts, 4, [true, true]), 4)).toBeNull();
    expect(noteFor(parts(cuts, 4, [false, false]), 4)).toBeNull();
  });

  it("comes back as the same sections and ticks when opened again", () => {
    const spans: CropSpan[] = [{ start: 2, startY: 0.4, end: 4, endY: 1 }];
    const cuts = cutsFor(spans, 6);
    expect(cuts.map((c) => [c.page, c.y])).toEqual([[1, 0], [2, 0.4], [5, 0]]);
    const p = partsForCuts(cuts, 6, [], (n) => `S${n}`);
    expect(p.map((x) => keptBy(spans, x))).toEqual([false, true, false]);
    const again = noteFor(p.map((x) => ({ ...x, keep: keptBy(spans, x) })), 6)!;
    expect(again.keep).toEqual(spans);
  });

  it("only reads a set note with sensible spans", () => {
    expect(spansOf(null)).toBeNull();
    expect(spansOf({ status: "cleared" })).toBeNull();
    expect(spansOf({ status: "set", keep: [{ start: "x" }] })).toBeNull();
    expect(spansOf({ status: "set", keep: [{ start: 1, startY: 0, end: 1, endY: 0.5 }] })).toHaveLength(1);
  });
});
