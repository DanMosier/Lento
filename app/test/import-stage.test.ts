import { describe, expect, it } from "vitest";
import type { LibraryFile, Piece } from "../src/core/library/model";
import { checkSteps, lentoConverted, pdfStage, pieceStage, sortStages, sourceLabel, tidyApproved, toApprove } from "../src/import/stage";
import { applyPriority, tidyPriority, type QueueView } from "../src/convert/queue";
import { lastBars, parseLive } from "../src/convert/live-model";


const pdf = (name: string, extra: Partial<LibraryFile> = {}): LibraryFile => ({ name, kind: "pdf", variant: "x", ...extra });
const piece = (id: string, files: LibraryFile[], extra: Partial<Piece> = {}): Piece => ({ id, title: id, composer: "", files, ...extra });

describe("import stages", () => {
  it("puts a PDF through checking, review, approved, converted", () => {
    expect(pdfStage(pdf("a.pdf"), {})).toBe("checking");
    expect(pdfStage(pdf("a.pdf", { scan: "good" }), {})).toBe("checking"); // split check still to come
    expect(pdfStage(pdf("a.pdf", { scan: "good", split_checked: true }), {})).toBe("review");
    expect(pdfStage(pdf("a.pdf", { scan: "good" }), {}, true)).toBe("review"); // "review them now anyway"
    expect(pdfStage(pdf("a.pdf", { pdf_review: "approved" }), {})).toBe("approved");
    expect(pdfStage(pdf("a.pdf"), { "a.pdf": "2026-12-12T00:00:00Z" })).toBe("approved"); // approved on this device
    expect(pdfStage(pdf("a.pdf", { musicxml: "a.musicxml" }), {})).toBe("converted");
    expect(pdfStage({ name: "a.musicxml", kind: "musicxml", variant: "" }, {})).toBeNull();
  });

  it("puts a piece where its least advanced PDF is", () => {
    const p = piece("p", [pdf("a.pdf", { musicxml: "a.musicxml" }), pdf("b.pdf", { scan: "poor", split_checked: true })]);
    expect(pieceStage(p, {})).toBe("review");
    expect(toApprove(p, {}).map((f) => f.name)).toEqual(["b.pdf"]);
    expect(pieceStage(piece("x", [{ name: "x.musicxml", kind: "musicxml", variant: "" }]), {})).toBe("converted");
  });

  it("sorts pieces into the tabs, newest first while checking", () => {
    const l = sortStages(
      [
        piece("old", [pdf("o.pdf")], { discovered: "2026-01-01" }),
        piece("new", [pdf("n.pdf")], { discovered: "2026-12-01" }),
        piece("ok", [pdf("k.pdf", { pdf_review: "approved" })]),
      ],
      {},
    );
    expect(l.checking.map((p) => p.id)).toEqual(["new", "old"]);
    expect(l.approved.map((p) => p.id)).toEqual(["ok"]);
    expect(l.all).toHaveLength(3);
  });

  it("says which checks are done", () => {
    expect(checkSteps(pdf("a.pdf", { scan: "poor" })).map((s) => s.done)).toEqual([true, false, false]);
    expect(checkSteps(pdf("a.pdf", { scan: "poor", split_checked: true, cleaned: "" })).map((s) => s.done)).toEqual([true, true, true]);
    expect(checkSteps(pdf("a.pdf", { scan: "good" }))).toHaveLength(2); // nothing to clean in a good scan
  });

  it("forgets approvals the index shows", () => {
    const pieces = [piece("p", [pdf("a.pdf", { pdf_review: "approved" }), pdf("b.pdf")])];
    expect(tidyApproved({ "a.pdf": "t", "b.pdf": "t", "gone.pdf": "t" }, pieces)).toEqual({ "b.pdf": "t" });
  });

  it("labels who made a MusicXML", () => {
    expect(sourceLabel(pdf("a.pdf", { made_by: "lento", engine: "homr" }))).toBe("Converted by Lento (homr)");
    expect(sourceLabel(pdf("a.pdf", { made_by: "added" }))).toBe("Added by hand");
    expect(sourceLabel(pdf("a.pdf", { from: "musescore" }))).toBe("Exported from MuseScore");
    expect(sourceLabel(pdf("a.pdf"))).toBe("");
  });

  it("counts only Lento's own conversions for Start fresh", () => {
    const index = {
      format: "lento-library" as const, version: 1, generated: "",
      pieces: [piece("p", [
        pdf("a.pdf", { musicxml: "a.musicxml", made_by: "lento", engine: "homr" }),
        pdf("b.pdf", { musicxml: "b.musicxml", made_by: "lento", engine: "legato" }),
        pdf("c.pdf", { musicxml: "c.musicxml", made_by: "flat" }),
        pdf("d.pdf", { musicxml: "d.musicxml", made_by: "added" }),
        pdf("e.pdf", { musicxml: "e.musicxml", made_by: "soundslice" }),
      ])],
    };
    expect(lentoConverted(index)).toBe(2);
  });
});

describe("prioritize", () => {
  const q = (name: string) => ({ name, title: name, sub: "" });
  const view: QueueView = { now: [{ ...q("busy"), elapsed_s: 0, fraction: null, left_s: null }], next: [q("a"), q("b"), q("c")], pickup: [q("late")], recent: [], batch: null };

  it("moves prioritized PDFs to the top of Up next, latest first", () => {
    const v = applyPriority(view, { c: "2026-12-12T10:00:00Z", late: "2026-12-12T11:00:00Z" });
    expect(v.next.map((i) => i.name)).toEqual(["late", "c", "a", "b"]);
    expect(v.pickup).toEqual([]);
    expect(applyPriority(view, {})).toBe(view);
  });

  it("forgets a priority once the PC has it next or is converting it", () => {
    const now = Date.parse("2026-12-12T12:00:00Z");
    const s = { pc: "pc", state: "converting", heartbeat: "", interval_s: 30, queue: ["c", "a"], current: "busy", results: [] };
    expect(tidyPriority({ c: "2026-12-12T11:59:00Z", a: "2026-12-12T11:59:00Z", busy: "2026-12-12T11:00:00Z" }, s, now)).toEqual({ a: "2026-12-12T11:59:00Z" });
    expect(tidyPriority({ a: "2026-12-11T00:00:00Z" }, s, now)).toEqual({}); // too old
  });
});

describe("watch live", () => {
  it("reads the PC's live file and keeps paths inside requests/_live", () => {
    expect(parseLive({ pdf: "a.pdf", page: 2, pages: 5, image: "requests/_live/page.jpg", bars: "../x" })).toMatchObject({ page: 2, pages: 5, image: "requests/_live/page.jpg", bars: "" });
    expect(parseLive({ pdf: "" })).toBeNull();
    expect(parseLive(null)).toBeNull();
  });

  it("cuts a score to its last bars, keeping clef and key", () => {
    const m = (n: number, attrs = "") => `<measure number="${n}">${attrs}<note><rest/><duration>4</duration></note></measure>`;
    const xml = `<score-partwise><part-list><score-part id="P1"/></part-list><part id="P1">${m(1, "<attributes><clef><sign>F</sign></clef></attributes>")}${[2, 3, 4, 5].map((n) => m(n)).join("")}</part></score-partwise>`;
    const { xml: cut, total } = lastBars(xml, 2);
    expect(total).toBe(5);
    expect(cut).not.toContain('number="3"');
    expect(cut).toContain('number="4"');
    expect(cut.match(/<sign>F<\/sign>/g)).toHaveLength(1);
  });
});
