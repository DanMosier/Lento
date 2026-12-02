import { describe, expect, it } from "vitest";
import { batches, destName, newRequest, parseCsv, parsePlan, problems, pruneEdits, requestFile, setEdit, slug, tickedFirst, toFile, visible, withEdit } from "../src/library/organize";

const CSV =
  "﻿batch,source,piece_id,variant,action,composer,title,note\r\n" +
  'New downloads (to file),"New downloads (to file)/Elgar - Salut d\'amour, Op. 12.pdf",elgar_salut-damour-op-12,score,move,Elgar,"Salut d\'amour, Op. 12",\r\n' +
  "New downloads (to file),New downloads (to file)/Elgar - Salut d'amour (1).pdf,elgar_salut-damour,score-2,check,Elgar,Salut d'amour,second download of Elgar - Salut d'amour.pdf\r\n" +
  'New downloads (to file),New downloads (to file)/scan 3.pdf,unknown_scan-3,score,move,,"a ""quoted"" title",\r\n' +
  "Old,Old/a.mxl,bach_a,score,skip,,,\r\n";

describe("organize plan", () => {
  it("reads the PC's CSV: BOM, quotes, commas and doubled quotes in cells", () => {
    expect(parseCsv('a,"b,c","d ""e"""\n1,2,3')).toEqual([["a", "b,c", 'd "e"'], ["1", "2", "3"]]);
    const rows = parsePlan(CSV);
    expect(rows).toHaveLength(4);
    expect(rows[0].source).toBe("New downloads (to file)/Elgar - Salut d'amour, Op. 12.pdf");
    expect(rows[0].title).toBe("Salut d'amour, Op. 12");
    expect(rows[2].title).toBe('a "quoted" title');
    expect(rows[1].note).toContain("second download");
  });

  it("counts each folder's files by what will happen to them, biggest first", () => {
    expect(batches(parsePlan(CSV))).toEqual([
      { batch: "New downloads (to file)", move: 2, check: 1, skip: 0 },
      { batch: "Old", move: 0, check: 0, skip: 1 },
    ]);
  });

  it("keeps edits apart from the plan, and drops them once the plan has them", () => {
    const rows = parsePlan(CSV);
    let edits = setEdit({}, rows[2], "piece_id", "unknown_lullaby");
    edits = setEdit(edits, rows[2], "variant", "cello");
    expect(withEdit(rows[2], edits)).toMatchObject({ piece_id: "unknown_lullaby", variant: "cello" });
    expect(setEdit(edits, rows[2], "variant", "score")[rows[2].source]).toEqual({ piece_id: "unknown_lullaby" }); // back to the plan's value
    const saved = parsePlan(CSV.replace("unknown_scan-3,score", "unknown_lullaby,cello"));
    expect(pruneEdits(saved, edits)).toEqual({});
    expect(pruneEdits(saved.slice(0, 2), edits)).toEqual({}); // filed since: gone
  });

  it("finds bad names and two files that would get the same name before the PC does", () => {
    const rows = parsePlan(CSV).map((r) => ({ ...r }));
    expect(problems(rows).size).toBe(0);
    rows[2].piece_id = "Not An Id";
    expect(problems(rows).get(rows[2].source)).toMatch(/composer_title/);
    rows[2].piece_id = "elgar_salut-damour-op-12";
    rows[2].source = "x/scan 3.pdf";
    const clash = problems(rows);
    expect(clash.size).toBe(2);
    expect(destName(rows[0])).toBe("elgar_salut-damour-op-12__score.pdf");
    expect(problems(rows.slice(0, 1), new Set(["elgar_salut-damour-op-12__score.pdf"])).size).toBe(1); // already in the library
  });

  it("filters a folder's rows by tab and search", () => {
    const rows = parsePlan(CSV);
    const b = "New downloads (to file)";
    expect(visible(rows, b, "move", "", {}, new Map())).toHaveLength(2);
    expect(visible(rows, b, "check", "", {}, new Map())).toHaveLength(1);
    expect(visible(rows, b, "move", "SALUT", {}, new Map())).toHaveLength(1);
    expect(visible(rows, b, "edited", "", setEdit({}, rows[0], "variant", "cello"), new Map())).toHaveLength(1);
  });

  it("names requests uniquely and makes ids like the PC's", () => {
    const r = newRequest("apply", {}, "New downloads (to file)", new Date("2026-12-01T01:02:03Z"));
    expect(requestFile(r)).toMatch(/^organize__20261201010203000-[a-z0-9]+\.json$/);
    expect(r).toMatchObject({ step: "apply", batch: "New downloads (to file)" });
    expect(slug("Saint-Saëns: Le Cygne")).toBe("saint-saens-le-cygne");
  });
});

describe("ticked files", () => {
  const row = (source: string, action = "move") => ({ batch: "b", source, piece_id: "a_b", variant: "score", action, composer: "", title: "", note: "" });
  const rows = [row("1.pdf"), row("2.pdf"), row("3.pdf", "check"), row("4.pdf")];

  it("lists the ticked ones first, keeping the order within each group", () => {
    expect(tickedFirst(rows, new Set(["4.pdf", "2.pdf"])).map((r) => r.source)).toEqual(["2.pdf", "4.pdf", "1.pdf", "3.pdf"]);
    expect(tickedFirst(rows, new Set())).toBe(rows);
  });

  it("files only the ticked files to file, or all of them when none is ticked", () => {
    expect(toFile(rows, new Set(["2.pdf", "3.pdf"]))).toEqual({ rows: [rows[1]], ticked: true }); // a row to check isn't filed
    expect(toFile(rows, new Set()).rows.map((r) => r.source)).toEqual(["1.pdf", "2.pdf", "4.pdf"]);
    expect(toFile(rows, new Set(["3.pdf"])).ticked).toBe(false);
  });

  it("names the ticked files in the request", () => {
    expect(newRequest("apply", {}, "b", new Date(), false, ["2.pdf"]).sources).toEqual(["2.pdf"]);
    expect(newRequest("apply", {}, "b")).not.toHaveProperty("sources");
  });
});

describe("answerTo", () => {
  it("finds an answer as the latest or among the recent ones", async () => {
    const { answerTo } = await import("../src/library/organize");
    const res = { last: { id: "b", step: "apply", ok: true }, recent: [{ id: "a", step: "plan", ok: true }, { id: "b", step: "apply", ok: true }] };
    expect(answerTo(res, "b")?.step).toBe("apply");
    expect(answerTo(res, "a")?.step).toBe("plan");
    expect(answerTo(res, "c")).toBeNull();
    expect(answerTo(null, "a")).toBeNull();
  });
});
