import { describe, expect, it } from "vitest";
import { mergeLog, takeLines, type Session } from "../src/core/practice-log";
import { minuteScale } from "../src/progress/charts";
import { addDays, buckets, byPiece, readLog, rowsOf, rulesChanged, secondsIn, totals, troubleSpots, within, type DayLog } from "../src/progress/data";

/** A log written by the practice log itself, so a change to its wording that Progress can't read fails here. */
function log(day: string, o: { id?: string; piece?: string | null; good?: number; issues?: string[]; bars?: string; secs?: number; rule?: string } = {}): string {
  const start = new Date(`${day}T18:05:00`).getTime();
  const id = o.id ?? `${day}T18:05:00.000Z-a`;
  const piece = o.piece === undefined ? "swan" : o.piece;
  const good = o.good ?? 30;
  const s: Session = {
    id, piece: { id: piece, title: `Title of ${piece ?? "a file"}`, file: `${piece ?? "own"}.musicxml` }, start, end: start + 1, secs: o.secs ?? 600, sound: 240, screens: ["Practice"], played: {}, rev: 1, sent: 0,
    entries: [
      { id: "t", at: start, head: `Recording checked: ${o.bars ?? "Measures 1 to 8"}`, lines: takeLines({
        right: { percent: Math.round(good * 2.5), good, graded: 40 }, warnings: [], spots: [{ fromMeasure: "3", toMeasure: "4", notes: ["G3 28 cents flat"], loopBpm: 54 }], issues: o.issues ?? [],
        summary: { inTunePercent: 50, tempo: null, pitch: "40 notes: 20 in tune (50%), 10 slightly off.", thresholds: o.rule ?? "In tune means within 10 cents.", timing: "2 early and 1 late by more than 100 ms.", scoreCheck: null, doubleStops: null },
      }) },
      { id: "c", at: start, head: "Claude's advice", lines: ["> - Correct: 1% (1 of 100 notes)", "> - Measure 9, beat 1, C3: missed"] },
    ],
  };
  return mergeLog("", s);
}
const rows = (...texts: string[]) => rowsOf(texts.map((t) => readLog(t) as DayLog));

describe("reading a practice log", () => {
  it("gets back what was logged", () => {
    const l = readLog(log("2026-12-24", { issues: ["Measure 3, beat 1.5, F#4: 21 cents flat and 146 ms early", "Measure 4, beat 2, A3: played Ab3 and 101 ms early", "Measure 5, beat 1, C2: in tune, 163 ms late", "Measure 6, beat 1, D3: missed", "Measure 7, beat 1, D3: heard E3: the score may be wrong here"] }))!;
    expect(l).toMatchObject({ piece: "swan", title: "Title of swan", day: "2026-12-24" });
    expect(l.sessions).toHaveLength(1);
    expect(l.sessions[0]).toMatchObject({ secs: 600, sound: 240 });
    expect(l.sessions[0].takes).toHaveLength(1); // not the numbers in Claude's words
    expect(l.sessions[0].takes[0]).toMatchObject({ from: "1", to: "8", good: 30, graded: 40, tuned: 20, pitched: 40, cut: false });
    expect(l.sessions[0].takes[0].trouble).toEqual([
      { bar: "3", note: "F#4", what: "flat and early" },
      { bar: "4", note: "A3", what: "wrong note and early" },
      { bar: "5", note: "C2", what: "late" },
      { bar: "6", note: "D3", what: "missed" },
    ]);
  });

  it("copes with a score outside the library, Windows line ends, hand edits and other files", () => {
    expect(readLog(log("2026-12-24", { piece: null }))!.piece).toBeNull();
    expect(readLog(log("2026-12-24").replace(/\n/g, "\r\n"))!.sessions[0].takes).toHaveLength(1);
    expect(readLog(`${log("2026-12-24")}\n\nmy own notes\n### mine`)!.sessions).toHaveLength(1);
    expect(readLog("shopping list")).toBeNull();
    expect([secondsIn("45 s"), secondsIn("12 min"), secondsIn("1 h 5 min"), secondsIn("0 s")]).toEqual([45, 720, 3900, 0]);
  });
});

describe("adding up", () => {
  it("counts a session once, as it was sent last, and follows a renamed piece", () => {
    const r = rowsOf([log("2026-12-24", { secs: 60 }), log("2026-12-24", { secs: 900 })].map((t) => readLog(t)!), (id) => `new ${id}`);
    expect(r).toHaveLength(1);
    expect(r[0].key).toBe("new swan");
    expect(totals(r)).toMatchObject({ secs: 900, days: 1, pieces: 1, takes: 1, right: 75, tuned: 50 });
  });

  it("puts each day in one bar: days, then weeks, then months", () => {
    const r = rows(log("2026-12-01"), log("2026-12-24"), log("2026-06-10"));
    const last = (from: string) => buckets(within(r, from, "2026-12-25"), from, "2026-12-25");
    expect(last("2026-11-26")).toHaveLength(30);
    expect(last("2026-11-26").filter((b) => b.secs).map((b) => b.from)).toEqual(["2026-12-01", "2026-12-24"]);
    expect(last("2026-09-27").map((b) => b.to).slice(-2)).toEqual(["2026-12-18", "2026-12-25"]);
    const months = last("2026-01-15");
    expect(months.map((b) => b.from.slice(5, 7))).toEqual(["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12"]);
    for (const from of ["2026-11-26", "2026-09-27", "2026-05-29", "2026-01-15"]) expect(last(from).reduce((n, b) => n + b.secs, 0)).toBe(from < "2026-06" ? 1800 : 1200);
    expect(addDays("2026-03-08", 1)).toBe("2026-03-09"); // the clocks change
  });

  it("compares a piece's first and newest check", () => {
    const [p] = byPiece(rows(log("2026-12-20", { good: 20 }), log("2026-12-24", { good: 36 })));
    expect(p).toMatchObject({ first: 50, newest: 90, days: 2, last: "2026-12-24" });
  });

  it("notices when the judging changed", () => {
    expect(rulesChanged(rows(log("2026-12-20"), log("2026-12-24")))).toBe(false);
    expect(rulesChanged(rows(log("2026-12-20"), log("2026-12-24", { rule: "In tune means within 20 cents." })))).toBe(true);
  });
});

describe("trouble spots", () => {
  const at = (bar: number, what = "30 cents sharp") => `Measure ${bar}, beat 1, E3: ${what}`;

  it("ranks measures by how often they go wrong in the checks that covered them", () => {
    const s = troubleSpots(rows(log("2026-12-21", { issues: [at(3), at(7)] }), log("2026-12-22", { issues: [at(7)] }), log("2026-12-23", { issues: [at(7, "missed")], bars: "Measures 5 to 8" })));
    expect(s.map((x) => [x.bar, x.hits, x.checks, x.clean])).toEqual([["7", 3, 3, false], ["3", 1, 2, true]]);
    expect(s[0].notes).toEqual([{ note: "E3", what: "sharp", times: 2 }, { note: "E3", what: "missed", times: 1 }]);
  });

  it("goes by the last 10 checks, so a fixed measure drops out", () => {
    const text = (i: number) => log(addDays("2026-12-01", i), { issues: i === 0 ? [at(3)] : [] });
    expect(troubleSpots(rows(...Array.from({ length: 10 }, (_, i) => text(i))))).toHaveLength(1);
    expect(troubleSpots(rows(...Array.from({ length: 11 }, (_, i) => text(i))))).toHaveLength(0);
  });

  it("doesn't call a measure clean when the log's list stopped before it", () => {
    const many = Array.from({ length: 70 }, () => at(2));
    const s = troubleSpots(rows(log("2026-12-20", { issues: [at(6)] }), log("2026-12-21", { issues: many })));
    expect(s.find((x) => x.bar === "6")).toMatchObject({ hits: 1, checks: 1, clean: false });
  });
});

it("the time axis uses familiar steps", () => {
  expect([0, 4, 37, 100, 700].map((m) => minuteScale(m))).toEqual([{ step: 5, max: 5 }, { step: 5, max: 5 }, { step: 10, max: 40 }, { step: 30, max: 120 }, { step: 180, max: 720 }]);
});

it("keeps the movements of a suite apart", () => {
  const issue = "Measure Menuet I m. 3, beat 1, D3: missed";
  const bars = "Measures Menuet I m. 1 to Menuet I m. 8";
  const [first] = readLog(log("2026-12-24", { bars, issues: [issue] }))!.sessions[0].takes;
  expect(first).toMatchObject({ from: "Menuet I m. 1", to: "Menuet I m. 8", trouble: [{ bar: "Menuet I m. 3", note: "D3", what: "missed" }] });
  const spots = troubleSpots(rows(log("2026-12-24", { id: "a", bars, issues: [issue] }), log("2026-12-25", { id: "b", bars }), log("2026-12-26", { id: "c", bars: "Measures Gigue m. 1 to Gigue m. 8" })));
  expect(spots).toMatchObject([{ bar: "Menuet I m. 3", hits: 1, checks: 2, clean: true }]);
});
