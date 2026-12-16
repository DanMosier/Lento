import { describe, expect, it } from "vitest";
import type { LibraryFile, Piece } from "../src/core/library/model";
import { lentoConverted, sourceLabel } from "../src/import/stage";
import { isImporting, pieceImporting } from "../src/core/library/model";
import { applyPriority, tidyPriority, type QueueView } from "../src/convert/queue";
import { lastBars, parseLive } from "../src/convert/live-model";


const pdf = (name: string, extra: Partial<LibraryFile> = {}): LibraryFile => ({ name, kind: "pdf", variant: "x", ...extra });
const piece = (id: string, files: LibraryFile[], extra: Partial<Piece> = {}): Piece => ({ id, title: id, composer: "", files, ...extra });

describe("intake and sources", () => {
  it("says a PDF is still importing until the PC has checked it", () => {
    expect(isImporting(pdf("a.pdf"))).toBe(true);
    expect(isImporting(pdf("a.pdf", { scan: "good" }))).toBe(true); // split check still to come
    expect(isImporting(pdf("a.pdf", { scan: "good", split_checked: true }))).toBe(false);
    expect(isImporting(pdf("a.pdf", { scan: "poor", split_checked: true }))).toBe(true); // cleaned copy still to come
    expect(isImporting(pdf("a.pdf", { scan: "poor", split_checked: true, cleaned: "" }))).toBe(false); // nothing to clean
    expect(isImporting(pdf("a.pdf", { musicxml: "a.musicxml" }))).toBe(false); // came with MusicXML
    expect(isImporting(pdf("a.pdf", { rendered: "verovio" }))).toBe(false); // made on the PC from MusicXML
    expect(isImporting({ name: "a.musicxml", kind: "musicxml", variant: "" })).toBe(false);
    expect(pieceImporting(piece("p", [pdf("a.pdf", { scan: "good", split_checked: true }), pdf("b.pdf")]))).toBe(true);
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
