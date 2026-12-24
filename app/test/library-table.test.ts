import { describe, expect, it } from "vitest";
import type { Piece } from "../src/core/library/model";
import { workViews } from "../src/core/library/works";
import { cell, choices, COLUMNS, libraryRows, rows, shortDate, withWorks, xmlState, type Filters } from "../src/library/table";

const pdf = (name: string, extra = {}) => ({ name, kind: "pdf" as const, variant: "x", ...extra });
const P: Piece[] = [
  { id: "a", title: "Elegie", composer: "Fauré, Gabriel", genre: "Romantic", year: "1880", instrumentation: "Duet (Cello & Piano)", files: [pdf("a.pdf", { musicxml: "a.musicxml", instruments: 2, bars: 84 })] },
  { id: "b", title: "Suite 1", composer: "Bach, Johann Sebastian", genre: "Baroque", year: "c. 1720", instrumentation: "Solo Cello", tags: ["bariolage"], files: [pdf("b.pdf"), pdf("b2.pdf")] },
  { id: "c", title: "The Swan", composer: "Saint-Saëns, Camille", genre: "Romantic", files: [pdf("c.pdf", { musicxml: "c.musicxml", quality: "REVIEW", instruments: 2, bars: 27 }), pdf("c2.pdf", { musicxml: "c2.musicxml", quality: "REVIEW", instruments: 1, bars: 27 })] },
  { id: "d", title: "Concerto", composer: "Élgar, Edward", year: "1919", files: [pdf("d.pdf")] },
];
const none: Filters = { query: "", genre: "", instrumentation: "", level: "", tag: "", musicxml: "" };

describe("library table", () => {
  it("sorts by composer by default order, ignoring accents, and by year as numbers with blanks last", () => {
    expect(rows(P, none, { by: "composer", desc: false }).map((p) => p.id)).toEqual(["b", "d", "a", "c"]);
    expect(rows(P, none, { by: "year", desc: false }).map((p) => p.id)).toEqual(["b", "a", "d", "c"]);
    expect(rows(P, none, { by: "year", desc: true }).map((p) => p.id)).toEqual(["d", "a", "b", "c"]); // blanks stay last
  });

  it("filters by genre, instrumentation, technique, MusicXML and search words together", () => {
    expect(rows(P, { ...none, genre: "Romantic" }, { by: "title", desc: false }).map((p) => p.id)).toEqual(["a", "c"]);
    expect(rows(P, { ...none, musicxml: "no" }, { by: "title", desc: false }).map((p) => p.id)).toEqual(["d", "b"]);
    expect(rows(P, { ...none, tag: "bariolage" }, { by: "title", desc: false }).map((p) => p.id)).toEqual(["b"]);
    expect(rows(P, { ...none, query: "romantic swan" }, { by: "title", desc: false }).map((p) => p.id)).toEqual(["c"]);
    expect(rows(P, { ...none, query: "solo" }, { by: "title", desc: false }).map((p) => p.id)).toEqual(["b"]);
  });

  it("shows each piece's instrument and bar counts, from its biggest MusicXML, and sorts by them", () => {
    expect([cell(P[0], "instruments"), cell(P[0], "bars")]).toEqual(["2", "84"]);
    expect([cell(P[2], "instruments"), cell(P[2], "bars")]).toEqual(["2", "27"]); // the duet, not the cello part alone
    expect(cell(P[1], "bars")).toBe(""); // no MusicXML, no count
    expect(rows(P, none, { by: "bars", desc: true }).map((p) => p.id)).toEqual(["a", "c", "b", "d"]);
  });

  it("has Opus right after Title, sorted by number however it was typed, and no Technique column", () => {
    expect(COLUMNS.slice(0, 3).map((c) => c.label)).toEqual(["Title", "Opus", "Composer"]);
    expect(COLUMNS.some((c) => c.id === "tags")).toBe(false);
    const Q = P.map((p, i) => ({ ...p, catalog_no: ["Op. 24", "BWV 1007", undefined, "Op.9"][i] }));
    expect(cell(Q[0], "catalog_no")).toBe("Op. 24");
    expect(rows(Q, none, { by: "catalog_no", desc: false }).map((p) => p.id)).toEqual(["b", "d", "a", "c"]); // blanks last
  });

  it("shows cells and filter choices", () => {
    expect(cell(P[1], "editions")).toBe("2");
    expect(cell(P[1], "tags")).toBe("bariolage");
    expect(xmlState(P[0])).toBe("Yes");
    expect(xmlState(P[2])).toBe("check");
    expect(xmlState(P[1])).toBe("");
    // approved MusicXML says Imported when it was added by hand, Approved when Lento converted it
    const ok = (made_by: string): Piece => ({ id: "e", title: "E", composer: "", files: [pdf("e.pdf", { musicxml: "e.musicxml", review: "approved", made_by })] });
    expect(xmlState(ok("added"))).toBe("Imported");
    expect(xmlState(ok("lento"))).toBe("Approved");
    expect(choices(P, "genre")).toEqual(["Romantic", "Baroque"]); // most common first
    expect(choices(P, "level")).toEqual([]);
  });

  it("has Last played right before Imported, sorted by time with unplayed pieces last; a work says its latest movement's", () => {
    expect(COLUMNS.slice(-2).map((c) => c.label)).toEqual(["Last played", "Imported"]);
    const played = { a: Date.parse("2026-12-20T15:00:00Z"), d: Date.parse("2026-12-20T18:00:00Z"), b: Date.parse("2025-03-01T12:00:00Z") };
    expect(cell(P[1], "played", played)).toBe(shortDate("2025-03-01T12:00:00Z"));
    expect(cell(P[2], "played", played)).toBe("");
    expect(rows(P, none, { by: "played", desc: true }, played).map((p) => p.id)).toEqual(["d", "a", "b", "c"]);
    expect(rows(P, none, { by: "played", desc: false }, played).map((p) => p.id)).toEqual(["b", "a", "d", "c"]);
    const work = { id: "w", title: "Pair", composer: "", movements: ["b", "c", "d"], created: 1, updated: 1 };
    const views = workViews({ format: "lento-works", version: 1, works: { w: work } } as Parameters<typeof workViews>[0], new Map(P.map((p) => [p.id, p])));
    const all = withWorks(played, views);
    expect(all["work:w"]).toBe(played.d);
    expect(libraryRows(P, views, none, { by: "played", desc: true }, { played: all }).rows.map((r) => r.p.id)).toEqual(["work:w", "a"]);
  });

  it("sorts by the date each piece was found, blanks last, and shows it as a short date", () => {
    const Q = P.map((p, i) => ({ ...p, discovered: ["2026-12-03T10:00:00Z", "2024-01-05T00:00:00Z", undefined, "2026-12-04T00:17:14Z"][i] }));
    expect(rows(Q, none, { by: "discovered", desc: true }).map((p) => p.id)).toEqual(["d", "a", "b", "c"]);
    expect(rows(Q, none, { by: "discovered", desc: false }).map((p) => p.id)).toEqual(["b", "a", "d", "c"]);
    // a PDF the PC hasn't checked yet says Importing beside its date
    expect(cell(Q[1], "discovered")).toBe(`${shortDate("2024-01-05T00:00:00Z")} · Importing`);
    const checked = { ...Q[1], files: Q[1].files.map((f) => ({ ...f, scan: "good", split_checked: true })) };
    expect(cell(checked, "discovered")).toBe(shortDate("2024-01-05T00:00:00Z"));
    expect(cell(Q[1], "discovered")).toMatch(/2024/);
    expect(cell(Q[2], "discovered")).toBe("");
  });
});
