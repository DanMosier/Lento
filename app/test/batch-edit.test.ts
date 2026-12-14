import { describe, expect, it } from "vitest";
import type { Piece } from "../src/core/library/model";
import { batchWrites, deleteQuestion, fieldValues, sendAll, shared } from "../src/library/edit";
import { rangeIds, type Row } from "../src/library/table";
import type { WorkView } from "../src/core/library/works";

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

describe("batch delete", () => {
  const f = (name: string) => ({ name, kind: "pdf" }) as Piece["files"][number];
  const ps = [p("a", { files: [f("a.pdf"), f("a.musicxml")] }), p("b", { files: [f("b.pdf")] })];

  it("says how many pieces and files go, and that they can come back", () => {
    const q = deleteQuestion(ps);
    expect(q).toContain("these 2 pieces, with 3 files in all");
    expect(q).toContain("Deleted (recoverable)");
  });

  it("sends one whole-piece request per piece and reports the ones that failed", async () => {
    const sent: string[] = [];
    const r = await sendAll(ps, "delete-piece", async (step, id) => {
      if (id === "b") throw new Error("offline");
      sent.push(`${step}:${id}`);
    });
    expect(sent).toEqual(["delete-piece:a"]);
    expect(r).toEqual({ done: ["a"], failed: ["b"], error: "offline" });
  });

  it("undoes with undelete-piece", async () => {
    const sent: string[] = [];
    const r = await sendAll(ps, "undelete-piece", async (step, id) => void sent.push(`${step}:${id}`));
    expect(sent).toEqual(["undelete-piece:a", "undelete-piece:b"]);
    expect(r.failed).toEqual([]);
  });
});

describe("shift+click range", () => {
  const work = { work: { id: "w" }, movements: [p("m1", {}), p("m2", {})] } as unknown as WorkView;
  const rows: Row[] = [{ p: p("a", {}) }, { p: work.movements[0], work }, { p: p("b", {}) }, { p: p("c", {}) }];

  it("ticks every row between the two, either way round, a work's row with all its movements", () => {
    expect(rangeIds(rows, 0, 2)).toEqual(["a", "m1", "m2", "b"]);
    expect(rangeIds(rows, 3, 2)).toEqual(["b", "c"]);
    expect(rangeIds(rows, 3, 3)).toEqual(["c"]);
  });
});
