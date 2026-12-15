import { describe, expect, it } from "vitest";
import type { Piece } from "../src/core/library/model";
import { batchRequestFile, newBatchRequest, parseBatch, parseProgress, progressLine, toReview } from "../src/core/library/batch-details";

const piece = (id: string, title: string, extra: Partial<Piece> = {}): Piece => ({ id, title, composer: "Beethoven", files: [], ...extra });

const sonata = piece("beethoven_cello-sonata-3", "Cello Sonata 3");
const rhapsody = piece("popper_hungarian-rhapsody", "Hungarian Rhapsody", { composer: "David Popper", catalog_no: "Op.68" });
const swan = piece("saint-saens_the-swan", "The Swan", { composer: "Saint-Saens", locked: true });
const lullaby = piece("unknown_lullaby", "Lullaby", { composer: "Unknown" });

const batch = parseBatch({
  state: "done",
  asked: "2026-12-15T06:00:00+00:00",
  results: {
    "beethoven_cello-sonata-3": { at: "x", source: "IMSLP", sure: false, found: { composer: "Ludwig van Beethoven", title: "Cello Sonata No.3", year: "1808" } },
    "popper_hungarian-rhapsody": { at: "x", source: "IMSLP", sure: true, found: { composer: "David Popper", title: "Hungarian Rhapsody" } }, // nothing new
    "saint-saens_the-swan": { at: "x", source: "IMSLP", sure: true, found: { year: "1886" } }, // locked pieces are offered too
    unknown_lullaby: { at: "x" }, // not found
    "gone_piece": { at: "x", found: { year: "1900" } }, // deleted since
  },
});

describe("batch import data", () => {
  it("lists only pieces with something new, sure matches first", () => {
    const items = toReview([sonata, rhapsody, swan, lullaby], batch);
    expect(items.map((i) => i.piece.id)).toEqual(["saint-saens_the-swan", "beethoven_cello-sonata-3"]);
    expect(items[1].changed).toBe(3);
  });

  it("leaves out pieces already taken or skipped on this device", () => {
    expect(toReview([sonata, swan], batch, new Set(["saint-saens_the-swan"])).map((i) => i.piece.id)).toEqual(["beethoven_cello-sonata-3"]);
  });

  it("drops out of the list once the piece has what was found", () => {
    const saved = { ...sonata, composer: "Ludwig van Beethoven", title: "Cello Sonata No.3", year: "1808" };
    expect(toReview([saved], batch)).toEqual([]);
  });

  it("says how far the PC has got", () => {
    expect(progressLine(null)).toEqual({ text: "", share: null });
    const run = parseProgress({ state: "running", total: 200, done: 50, left: 150, found: 40, new: 30 })!;
    const line = progressLine(run);
    expect(line.share).toBe(0.25);
    expect(line.text).toContain("50 of 200 pieces");
    expect(line.text).toContain("30 with something new");
    expect(line.text).toContain("13 min of PC time");
    expect(progressLine({ ...run, state: "stopped" }).text).toContain("Carry on");
    expect(progressLine({ ...run, state: "done", done: 200, left: 0 }).text).toMatch(/^Done: looked up 200 of 200/);
    expect(progressLine(parseProgress({ state: "done", total: 0, message: "No pieces to look up." })).text).toBe("No pieces to look up.");
  });

  it("reads broken files safely", () => {
    expect(parseProgress(null)).toBeNull();
    expect(parseProgress({ state: "running", total: "x" })?.total).toBe(0);
    expect(parseBatch(null).results).toEqual({});
  });

  it("names the request so the PC's details requests don't pick it up", () => {
    const r = newBatchRequest("start", "all", new Date("2026-12-15T06:00:00Z"));
    expect(r).toMatchObject({ step: "start", which: "all" });
    expect(batchRequestFile(r.id)).toMatch(/^details_batch__20261215060000000-\w+\.json$/);
    expect(batchRequestFile(r.id).startsWith("details__")).toBe(false);
  });
});
