import { describe, expect, it } from "vitest";
import type { Piece } from "../src/core/library/model";
import { changes, newRequest, scoreFiles, parseChecks, progress, requestFile, search, settle, sortOut, suggested, tabOf, toWrite, type CheckFile } from "../src/core/library/details";

const piece = (id: string, title: string, extra: Partial<Piece> = {}): Piece => ({ id, title, composer: "Beethoven", files: [], ...extra });

const sonata = piece("beethoven_cello-sonata-3", "Cello Sonata 3");
const rhapsody = piece("popper_hungarian-rhapsody", "Hungarian Rhapsody", { composer: "David Popper", catalog_no: "Op.68" });
const swan = piece("saint-saens_the-swan", "The Swan", { composer: "Saint-Saens", locked: true });
const mystery = piece("unknown_lullaby", "Lullaby", { composer: "Unknown" });
const unchecked = piece("faure_elegie", "Elegie", { composer: "Faure" });

const checks: CheckFile = parseChecks(
  JSON.stringify({
    total: 4,
    checked: 3,
    pieces: {
      "beethoven_cello-sonata-3": {
        at: "2026-12-02T03:00:00Z",
        source: "IMSLP",
        sure: true,
        found: { composer: "Ludwig van Beethoven", title: "Cello Sonata No.3 in A major, Op.69", catalog_no: "Op.69", key: "A major" },
      },
      "popper_hungarian-rhapsody": { at: "x", source: "IMSLP", sure: true, found: { composer: "David Popper", title: "Hungarian Rhapsody", catalog_no: "Op.68" } },
      unknown_lullaby: { at: "x" },
    },
  }),
);

describe("library details check", () => {
  it("shows only what differs from the piece now", () => {
    expect(changes(sonata, checks.pieces[sonata.id]).map((c) => c.field)).toEqual(["title", "composer", "catalog_no", "key"]);
    expect(changes(rhapsody, checks.pieces[rhapsody.id])).toEqual([]);
    expect(changes(mystery, checks.pieces[mystery.id])).toEqual([]);
  });

  it("sorts every piece into its tab; locked ones are never up for review", () => {
    const lists = sortOut([sonata, rhapsody, swan, mystery, unchecked], checks);
    expect(lists.review.map((p) => p.id)).toEqual([sonata.id]);
    expect(lists.same.map((p) => p.id)).toEqual([rhapsody.id]);
    expect(lists.none.map((p) => p.id)).toEqual([mystery.id]);
    expect(lists.locked.map((p) => p.id)).toEqual([swan.id]);
    expect(tabOf(swan, { at: "x", found: { title: "Le cygne" } })).toBe("locked"); // even with a suggestion
    expect(tabOf(unchecked, undefined)).toBeNull(); // not checked yet
  });

  it("moves a piece to Locked as soon as its lock is sent, and off it as soon as it's unlocked", () => {
    const sent = { [sonata.id]: { id: "r1", step: "lock" as const, sent: 0 }, [swan.id]: { id: "r2", step: "unlock" as const, sent: 0 } };
    const lists = sortOut([sonata, swan], checks, sent);
    expect(lists.locked.map((p) => p.id)).toEqual([sonata.id]);
    expect(lists.review).toEqual([]);
  });

  it("locks with only the fields that change", () => {
    const d = suggested(sonata, checks.pieces[sonata.id]);
    expect(d.title).toBe("Cello Sonata No.3 in A major, Op.69");
    expect(toWrite(sonata, { ...d, year: " 1808 " })).toEqual({
      title: "Cello Sonata No.3 in A major, Op.69",
      composer: "Ludwig van Beethoven",
      catalog_no: "Op.69",
      key: "A major",
      year: "1808",
    });
    expect(toWrite(rhapsody, suggested(rhapsody, checks.pieces[rhapsody.id]))).toEqual({});
  });

  it("settles a sent request once the PC answers it, or library.json shows it done", () => {
    const sent = {
      [sonata.id]: { id: "r1", step: "lock" as const, sent: 0, details: { title: "Cello Sonata No.3 in A major, Op.69" } },
      [rhapsody.id]: { id: "r2", step: "lock" as const, sent: 0, details: {} },
      [swan.id]: { id: "r3", step: "unlock" as const, sent: 0 },
    };
    const now = [piece(sonata.id, "Cello Sonata No.3 in A major, Op.69", { locked: true }), rhapsody, swan];
    const { left, answered } = settle(sent, { recent: [{ id: "r2", ok: true, message: "locked 1 piece" }] }, now);
    expect(Object.keys(left)).toEqual([swan.id]); // sonata: library.json has it; rhapsody: answered
    expect(answered.map((a) => a.id)).toEqual(["r2"]);
  });

  it("searches ids, titles, composers and found titles, accents or not", () => {
    expect(search([sonata, rhapsody], checks, "op.69").map((p) => p.id)).toEqual([sonata.id]);
    expect(search([rhapsody], checks, "POPPER hungarian")).toHaveLength(1);
    expect(search([piece("faure_elegie", "Élégie")], checks, "elegie")).toHaveLength(1);
  });

  it("says how far the first run has got", () => {
    expect(progress(null)).toMatch(/hasn't started/);
    expect(progress({ total: 2252, checked: 340, pieces: {} })).toBe(
      "Your PC has checked 340 of 2,252 pieces (about 3 hours of PC time to go, while it's on and idle).",
    );
    expect(progress({ total: 10, checked: 10, pieces: {} })).toMatch(/checked all 10/);
  });

  it("names the request file after the request", () => {
    const r = newRequest("lock", { [sonata.id]: {} }, new Date("2026-12-02T04:00:00Z"));
    expect(requestFile(r)).toMatch(/^details__20261202040000000-[a-z0-9]+\.json$/);
    expect(r.step).toBe("lock");
  });

  it("lists a piece's scores: each PDF with its MusicXML, then MusicXML alone", () => {
    const p = piece("x_y", "Y", {
      files: [
        { name: "x_y__cello.pdf", kind: "pdf", variant: "cello", musicxml: "x_y__cello.musicxml" },
        { name: "x_y__piano.pdf", kind: "pdf", variant: "piano", edition: "Peters" },
        { name: "x_y__score.musicxml", kind: "musicxml", variant: "score" },
      ],
    });
    expect(scoreFiles(p)).toEqual([
      { label: "cello", pdf: "x_y__cello.pdf", musicxml: "x_y__cello.musicxml" },
      { label: "Peters", pdf: "x_y__piano.pdf", musicxml: undefined },
      { label: "score", musicxml: "x_y__score.musicxml" },
    ]);
  });
});
