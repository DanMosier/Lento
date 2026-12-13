import { describe, expect, it } from "vitest";
import type { Piece } from "../src/core/library/model";
import { batchWrites, fieldValues, shared } from "../src/library/edit";

const p = (id: string, extra: Partial<Piece>): Piece => ({ id, title: id, composer: "", files: [], ...extra });

describe("batch edit", () => {
  const ps = [p("a", { composer: "J. S. Bach", catalog_no: "BWV 1007" }), p("b", { composer: "J. S. Bach", catalog_no: "BWV 1008" }), p("c", { composer: "Bach" })];

  it("shows what the pieces share, and leaves mixed fields empty", () => {
    expect(shared(ps.slice(0, 2))).toMatchObject({ composer: "J. S. Bach" });
    expect(shared(ps.slice(0, 2)).catalog_no).toBeUndefined();
    expect(shared(ps).composer).toBeUndefined();
  });

  it("writes only the changed fields, and only to pieces that differ", () => {
    expect(batchWrites(ps, { composer: "Johann Sebastian Bach" })).toEqual({
      a: { composer: "Johann Sebastian Bach" },
      b: { composer: "Johann Sebastian Bach" },
      c: { composer: "Johann Sebastian Bach" },
    });
    expect(batchWrites(ps, { composer: "J. S. Bach" })).toEqual({ c: { composer: "J. S. Bach" } });
    expect(batchWrites(ps, {})).toEqual({});
  });

  it("suggests a field's values from the library, most used first", () => {
    expect(fieldValues(ps, "composer")).toEqual(["J. S. Bach", "Bach"]);
    expect(fieldValues(ps, "level")).toEqual([]);
  });
});
