import { describe, expect, it } from "vitest";
import type { Piece } from "../src/core/library/model";
import {
  workChoiceLabel,
  addToWork,
  commonTitle,
  createWork,
  deleteWork,
  editWork,
  emptyWorks,
  mergeWorks,
  moveInWork,
  movementLabel,
  parseWorks,
  removeFromWork,
  sameWorks,
  splitTitle,
  suggestionFor,
  suggestWorks,
  workOfPiece,
  workViews,
} from "../src/core/library/works";
import { libraryRows, type Filters } from "../src/library/table";

const piece = (id: string, title: string, composer = "Beethoven", extra: Partial<Piece> = {}): Piece => ({ id, title, composer, files: [{ name: `${id}__score.pdf`, kind: "pdf", variant: "score" }], ...extra });

describe("works", () => {
  it("makes, reorders, edits and ungroups a work; a piece belongs to one work at most", () => {
    let { works: w, id } = createWork(emptyWorks(), "  Symphony No. 9 ", ["m1", "m2", "m3", "m1"], 100, "w1");
    expect(w.works.w1).toMatchObject({ title: "Symphony No. 9", movements: ["m1", "m2", "m3"], created: 100 });
    w = moveInWork(w, id, 2, -1, 110);
    expect(w.works.w1.movements).toEqual(["m1", "m3", "m2"]);
    w = addToWork(w, id, "m4", 120);
    w = removeFromWork(w, "m3", 130);
    expect(w.works.w1.movements).toEqual(["m1", "m2", "m4"]);
    w = editWork(w, id, { title: "Symphony No. 9 in D minor" }, 140);
    expect(w.works.w1.title).toBe("Symphony No. 9 in D minor");
    // making another work of m4 takes it out of the first
    w = createWork(w, "Other", ["m4"], 150, "w2").works;
    expect(w.works.w1.movements).toEqual(["m1", "m2"]);
    expect(workOfPiece(w).get("m4")?.id).toBe("w2");
    w = deleteWork(w, "w1", 160);
    expect(w.works.w1.deleted).toBe(true);
    expect(workOfPiece(w).has("m1")).toBe(false);
  });

  it("merges two devices work by work, the newer change winning, and survives a round trip", () => {
    const base = createWork(emptyWorks(), "A", ["a1", "a2"], 10, "wa").works;
    const phone = editWork(base, "wa", { title: "A (phone)" }, 50);
    const pc = createWork(base, "B", ["b1", "b2"], 40, "wb").works;
    const m = mergeWorks(phone, pc);
    expect(m.works.wa.title).toBe("A (phone)");
    expect(m.works.wb.movements).toEqual(["b1", "b2"]);
    expect(sameWorks(m, mergeWorks(pc, phone))).toBe(true);
    expect(sameWorks(parseWorks(JSON.parse(JSON.stringify(m))), m)).toBe(true);
    expect(parseWorks({ works: { x: { title: 3 } } }).works).toEqual({});
  });

  it("names a movement without the work's title in front", () => {
    expect(movementLabel({ title: "Symphony No. 9" }, { title: "Symphony No. 9: II. Molto vivace" }, 1)).toBe("2. Molto vivace");
    expect(movementLabel({ title: "Suite No. 1" }, { title: "Prelude" }, 0)).toBe("1. Prelude");
    expect(movementLabel({ title: "Symphony No. 9" }, { title: "Symphony No. 9 - Mvt 3" }, 2)).toBe("3. Mvt 3");
    expect(movementLabel({ title: "Symphony No. 9" }, { title: "Symphony No. 9 - Mvt 3: Adagio" }, 2)).toBe("3. Adagio");
  });
});

describe("suggesting works from titles", () => {
  it("reads common movement titles", () => {
    expect(splitTitle("Symphony No. 9 - Mvt. 2")).toEqual({ base: "Symphony No. 9", n: 2 });
    expect(splitTitle("Cello Sonata, 3rd movement")).toEqual({ base: "Cello Sonata", n: 3 });
    expect(splitTitle("Cello Suite No. 1: IV. Sarabande")).toEqual({ base: "Cello Suite No. 1", n: 4 });
    expect(splitTitle("Symphony 5 Movement III")).toEqual({ base: "Symphony 5", n: 3 });
    expect(splitTitle("Cello Suite No. 3 - Courante")?.base).toBe("Cello Suite No. 3");
    expect(splitTitle("Cello Suite No. 3 - Bourrée II")!.n).toBeGreaterThan(splitTitle("Cello Suite No. 3 - Bourrée I")!.n);
    expect(splitTitle("Symphony No. 9")).toBeNull();
    expect(splitTitle("The Swan")).toBeNull();
  });

  it("groups pieces by composer and work, in movement order, leaving pieces already in a work", () => {
    const ps = [
      piece("b4", "Symphony No. 9 - Mvt 4"),
      piece("b1", "Symphony No. 9 - Mvt 1"),
      piece("b2", "Symphony No. 9 - Mvt 2"),
      piece("x1", "Symphony No. 9 - Mvt 1", "Dvorak"), // another composer's ninth, alone
      piece("s", "The Swan", "Saint-Saëns"),
    ];
    const [g, ...rest] = suggestWorks(ps);
    expect(rest).toEqual([]);
    expect(g.title).toBe("Symphony No. 9");
    expect(g.pieces.map((p) => p.id)).toEqual(["b1", "b2", "b4"]);
    expect(suggestWorks(ps, new Set(["b1", "b2"]))).toEqual([]);
    expect(suggestionFor(ps[2], ps, new Set())?.pieces).toHaveLength(3);
    expect(suggestionFor(ps[4], ps, new Set())).toBeNull();
  });

  it("guesses a name for pieces ticked by hand", () => {
    expect(commonTitle(["Sonata in G - Allegro", "Sonata in G - Adagio"])).toBe("Sonata in G");
    expect(commonTitle(["Symphony No. 9 - Mvt 1", "Symphony No. 9 - Mvt 2"])).toBe("Symphony No. 9");
    expect(commonTitle(["Swan", "Elephant"])).toBe("Swan");
  });
});

describe("the Library's rows with works", () => {
  const none: Filters = { query: "", genre: "", instrumentation: "", level: "", tag: "", musicxml: "" };
  const ps = [
    piece("beethoven_sym9-1", "Symphony No. 9: I. Allegro ma non troppo", "Beethoven", { genre: "Classical" }),
    piece("beethoven_sym9-2", "Symphony No. 9: II. Molto vivace"),
    piece("bach_suite-1", "Cello Suite No. 1", "Bach"),
    piece("elgar_salut", "Salut d'amour", "Elgar"),
  ];
  const byId = new Map(ps.map((p) => [p.id, p]));
  const w = createWork(emptyWorks(), "Symphony No. 9", ["beethoven_sym9-1", "beethoven_sym9-2", "inbox:inbox/x.pdf"], 1, "w9").works;
  const views = workViews(w, byId);

  it("shows a work as one row sorted among the pieces, closed, with what its movements say", () => {
    const { rows, count, total } = libraryRows(ps, views, none, { by: "composer", desc: false });
    expect(rows.map((r) => r.p.title)).toEqual(["Cello Suite No. 1", "Symphony No. 9", "Salut d'amour"]);
    expect(rows[1].work?.movements).toHaveLength(2); // the inbox one isn't filed yet
    expect(rows[1].open).toBe(false);
    expect(rows[1].p.genre).toBe("Classical");
    expect([count, total]).toEqual([3, 3]);
  });

  it("opens a work by hand to its movements, in order", () => {
    const { rows } = libraryRows(ps, views, none, { by: "title", desc: true }, { opened: new Map([["w9", true]]) });
    const i = rows.findIndex((r) => r.work);
    expect(rows.slice(i + 1, i + 3).map((r) => r.label)).toEqual(["1. Allegro ma non troppo", "2. Molto vivace"]);
  });

  it("finds movements by their own titles: the work opens with just those", () => {
    const { rows } = libraryRows(ps, views, { ...none, query: "vivace" }, { by: "title", desc: false });
    expect(rows.map((r) => r.label ?? r.p.title)).toEqual(["Symphony No. 9", "2. Molto vivace"]);
    expect(rows[0].open).toBe(true);
  });

  it("shows favorite works and works with favorite movements", () => {
    const f1 = libraryRows(ps, views, none, { by: "title", desc: false }, { favorites: new Set(["work:w9"]) });
    expect(f1.rows.map((r) => r.p.title)).toEqual(["Symphony No. 9"]);
    const f2 = libraryRows(ps, views, none, { by: "title", desc: false }, { favorites: new Set(["beethoven_sym9-2", "elgar_salut"]) });
    expect(f2.rows.map((r) => r.label ?? r.p.title)).toEqual(["Salut d'amour", "Symphony No. 9", "2. Molto vivace"]);
  });
});

describe("a work as a choice in Add to work", () => {
  it("shows the composer after the title, so two Symphony No. 5s differ", () => {
    expect(workChoiceLabel("Symphony No. 5", "Shostakovich, Dmitri")).toBe("Symphony No. 5 · Shostakovich, Dmitri");
    expect(workChoiceLabel("Symphony No. 5", "Beethoven, Ludwig van")).toBe("Symphony No. 5 · Beethoven, Ludwig van");
    expect(workChoiceLabel("The Planets", " ")).toBe("The Planets");
  });
});
