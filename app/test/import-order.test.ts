import { describe, expect, it } from "vitest";
import type { LibraryFile, Piece } from "../src/core/library/model";
import { order, pieceKeys, qualityVerdict, scanVerdict } from "../src/import/order";

const pdf = (name: string, extra: Partial<LibraryFile> = {}): LibraryFile => ({ name, kind: "pdf", variant: "score", ...extra }) as LibraryFile;
const piece = (title: string, discovered: string, files: LibraryFile[]): Piece => ({ id: title, title, composer: "", discovered, files }) as Piece;

const lib = [
  piece("Bach Suite 2", "2026-12-03T00:00:00Z", [pdf("b.pdf", { scan: "good", likely: 90 })]),
  piece("Elgar Salut", "2026-12-10T00:00:00Z", [pdf("e.pdf", { scan: "poor", likely: 20 })]),
  piece("bach Suite 10", "", [pdf("c.pdf")]),
  piece("Adagio", "2026-12-01T00:00:00Z", [pdf("a.pdf", { scan: "check", likely: 55 }), pdf("a2.pdf", { scan: "good" })]),
];
const titles = (l: Piece[]) => l.map((p) => p.title);

describe("Import sort and filter", () => {
  it("sorts A-Z (numbers in order, case ignored) and Z-A", () => {
    expect(titles(order(lib, "az", "all", pieceKeys))).toEqual(["Adagio", "Bach Suite 2", "bach Suite 10", "Elgar Salut"]);
    expect(titles(order(lib, "za", "all", pieceKeys))).toEqual(["Elgar Salut", "bach Suite 10", "Bach Suite 2", "Adagio"]);
  });
  it("sorts by date added, undated last both ways", () => {
    expect(titles(order(lib, "new", "all", pieceKeys))).toEqual(["Elgar Salut", "Bach Suite 2", "Adagio", "bach Suite 10"]);
    expect(titles(order(lib, "old", "all", pieceKeys))).toEqual(["Adagio", "Bach Suite 2", "Elgar Salut", "bach Suite 10"]);
  });
  it("puts likely wrong first, worst scan first", () => {
    expect(titles(order(lib, "worst", "all", pieceKeys))).toEqual(["Elgar Salut", "Adagio", "bach Suite 10", "Bach Suite 2"]);
  });
  it("filters by the check: a piece is likely wrong if any PDF is", () => {
    expect(titles(order(lib, "az", "good", pieceKeys))).toEqual(["Bach Suite 2"]);
    expect(titles(order(lib, "az", "wrong", pieceKeys))).toEqual(["Adagio", "Elgar Salut"]);
    expect(titles(order(lib, "az", "unchecked", pieceKeys))).toEqual(["bach Suite 10"]);
  });
  it("reads scan grades and converter checks", () => {
    expect(["good", "check", "poor", undefined].map((scan) => scanVerdict(pdf("x", { scan })))).toEqual(["good", "wrong", "wrong", "unchecked"]);
    expect(["OK", "REVIEW", "UNRELIABLE", undefined].map((quality) => qualityVerdict(pdf("x", { quality })))).toEqual(["good", "wrong", "wrong", "unchecked"]);
  });
  it("sorts 5,000 pieces fast", () => {
    const big = Array.from({ length: 5000 }, (_, i) => piece(`Piece ${(i * 7919) % 5000}`, `2026-12-${String((i % 28) + 1).padStart(2, "0")}T00:00:00Z`, [pdf(`${i}.pdf`, { scan: i % 3 ? "good" : "poor" })]));
    const t = performance.now();
    for (const s of ["az", "new", "worst"] as const) order(big, s, "all", pieceKeys);
    expect(performance.now() - t).toBeLessThan(500);
  });
});
