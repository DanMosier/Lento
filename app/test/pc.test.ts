import { describe, expect, it } from "vitest";
import { ago, FEATURES, fixLabel, learningSummary, LOG_LINES, logTail, pcActivity, pcLanes, pcSummary, secondsAgo } from "../src/core/pc";
import type { PcStatus } from "../src/core/library/model";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const status = (over: Partial<PcStatus> = {}): PcStatus => ({ pc: "CELLO-PC", state: "idle", heartbeat: "2026-12-01T11:59:30Z", interval_s: 30, queue: [], current: null, results: [], ...over });

describe("which PC runs the PC jobs", () => {
  it("says no PC has connected when the watcher never ran", () => {
    const s = pcSummary(null, NOW);
    expect(s.state).toBe("none");
    expect(s.text).toContain("No PC has connected");
  });
  it("names the PC and says it's on when the heartbeat is fresh", () => {
    const s = pcSummary(status(), NOW);
    expect(s).toMatchObject({ state: "on", name: "CELLO-PC" });
    expect(s.text).toContain("CELLO-PC is on and watching.");
    expect(s.beat).toBe("Ready, waiting for work · last check 30 s ago");
  });
  it("counts the live heartbeat up in seconds, then minutes", () => {
    expect(secondsAgo("2026-12-01T11:59:56Z", NOW)).toBe("4 s ago");
    expect(secondsAgo("2026-12-01T11:55:00Z", NOW)).toBe("5 min ago");
    expect(pcSummary(status({ state: "converting", batch: { total: 1, done: 0, started: "2026-12-01T11:58:00Z" } }), NOW).beat).toBe("Working · last heartbeat 30 s ago");
    expect(pcSummary(status({ heartbeat: "2026-12-01T09:00:00Z" }), NOW).beat).toBeUndefined();
  });
  it("says it's busy while converting", () => {
    expect(pcSummary(status({ state: "converting", batch: { total: 2, done: 0, started: "2026-12-01T11:58:00Z" } }), NOW).state).toBe("busy");
  });
  it("says it's late, not off, while Google Drive on the PC is behind on uploading", () => {
    const late = pcSummary(status({ heartbeat: "2026-12-01T11:38:00Z" }), NOW); // 22 min: a real Drive delay
    expect(late.state).toBe("late");
    expect(late.text).toContain("Haven't heard from CELLO-PC for 22 min");
    expect(late.text).toContain("Google Drive");
    expect(late.beat).toBe("Waiting for Google Drive · last heartbeat 22 min ago");
    expect(pcSummary(status({ heartbeat: "2026-12-01T11:56:00Z" }), NOW).state).toBe("late"); // just past the 3.5 min of looks
    expect(pcSummary(status({ heartbeat: "2026-12-01T11:57:00Z" }), NOW).state).toBe("on");
    expect(pcSummary(status({ heartbeat: "2026-12-01T11:14:00Z" }), NOW).state).toBe("off"); // 46 min
  });
  it("says it's off when the heartbeat is old or it stopped", () => {
    const old = pcSummary(status({ heartbeat: "2026-12-01T09:00:00Z" }), NOW);
    expect(old.state).toBe("off");
    expect(old.text).toContain("last seen 3 h ago");
    expect(pcSummary(status({ state: "stopped" }), NOW).state).toBe("off");
  });
  it("copes with a missing PC name or a broken heartbeat", () => {
    expect(pcSummary(status({ pc: "" }), NOW).name).toBe("Your PC");
    expect(ago("not a date", NOW)).toBe("at an unknown time");
  });
  it("lists Import as needing the PC, and Practice, Tuner and Exercises as this device only", () => {
    const needs = Object.fromEntries(FEATURES.map((f) => [f.name, f.needs]));
    expect(needs["Import"]).toContain("pc");
    for (const n of ["Practice", "Tuner", "Exercises"]) expect(needs[n]).toEqual(["device"]);
  });
});

describe("the PC watcher's log", () => {
  const LOG = [
    "2026-12-02 06:50:00  watching G:/Cello/requests every 30 s (Ctrl+C to stop)",
    "2026-12-02 06:51:02  2 PDF(s) queued",
    "2026-12-02 06:52:40  done: 2 converted, 0 failed",
    "2026-12-02 06:53:10  lookup: couldn't reach IMSLP",
    "2026-12-02 06:54:00  Traceback (most recent call last):",
    '2026-12-02 06:54:00    File "watch.py", line 12, in run',
    "2026-12-02 06:54:00  KeyError: 'pc'",
    "2026-12-02 06:55:00  library changed: library.json rebuilt (412 pieces)",
    "",
  ].join("\n");

  it("splits each line into the PC's time and the message", () => {
    const lines = logTail(LOG);
    expect(lines).toHaveLength(8);
    expect(lines[0]).toEqual({ time: "2026-12-02 06:50:00", text: "watching G:/Cello/requests every 30 s (Ctrl+C to stop)", problem: false, lane: "" });
  });
  it("marks problems, a whole Python error included, but not a summary saying 0 failed", () => {
    expect(logTail(LOG).map((l) => l.problem)).toEqual([false, false, false, true, true, true, true, false]);
  });
  it("keeps only the last lines asked for, oldest first", () => {
    const many = Array.from({ length: 500 }, (_, i) => `2026-12-02 07:00:00  line ${i}`).join("\n");
    const lines = logTail(many);
    expect(lines).toHaveLength(LOG_LINES);
    expect(lines[0].text).toBe("line 300");
    expect(lines[LOG_LINES - 1].text).toBe("line 499");
  });
  it("drops a partial first line when the text starts part-way into the file, and copes with old lines without a time", () => {
    expect(logTail("ed 3 PDFs\nlibrary folder found\n", 200, true)).toEqual([{ time: "", text: "library folder found", problem: false, lane: "" }]);
    expect(logTail("an old line\r\n")[0]).toEqual({ time: "", text: "an old line", problem: false, lane: "" });
  });
});

describe("what homr has learned", () => {
  it("is empty before any correction", () => {
    expect(learningSummary(undefined)).toBe("");
    expect(learningSummary({ scores: 0, per_100_bars: null, top: [], fixes_on: [], staves: 0, worth_from: 300 })).toBe("");
  });
  it("names the common mistakes and the fixes in words", () => {
    const text = learningSummary({
      scores: 12, per_100_bars: 3.1, top: [{ label: "wrong clef", count: 14 }, { label: "note in the wrong octave", count: 9 }],
      fixes_on: ["clef:cello:C3>C4", "merge_bars"], staves: 180, worth_from: 300,
    });
    expect(text).toContain("From 12 homr readings");
    expect(text).toContain("about 3.1 mistakes per 100 bars");
    expect(text).toContain("wrong clef (14), note in the wrong octave (9)");
    expect(text).toContain("cello tenor clefs read as alto; dashed lines read as barlines");
    expect(text).toContain("180 of about 300 staff lines");
  });
  it("labels a learned clef fix", () => {
    expect(fixLabel("clef:bassoon:G2>C4")).toBe("bassoon tenor clefs read as treble");
  });
});

describe("a step the PC is doing on top of its state", () => {
  it("says when the PC is updating library.json, idle or mid-batch", () => {
    expect(pcSummary(status({ updating: "updating library.json: asked from the app 4 s ago (Rebuild now)" }), NOW).text).toBe(
      "CELLO-PC is on and updating library.json: asked from the app 4 s ago (Rebuild now).",
    );
    const mid = pcSummary(status({ state: "converting", updating: "updating library.json: a piece finished converting" }), NOW);
    expect(mid.text).toContain("converting PDFs. Now updating library.json: a piece finished converting.");
  });
});

describe("what your PC is doing", () => {
  const T = (min: number): string => new Date(NOW - min * 60_000).toISOString();
  it("shows nothing for a PC that's off, and waiting for work when idle", () => {
    expect(pcActivity(status({ state: "stopped" }), NOW)).toBeNull();
    const a = pcActivity(status({ waiting: { counts: {}, convert: [], at: T(0) }, background: { pdfs: 0 } }), NOW)!;
    expect(a).toMatchObject({ now: "Waiting for work.", waiting: "Nothing waiting.", background: "Background jobs: all caught up." });
    expect(a.stalled).toBeUndefined();
  });
  it("shows the PDF converting now, its page, the batch and when it started and last moved", () => {
    const a = pcActivity(status({
      state: "converting", current_files: ["bach__suite.pdf"], since: T(18), progress_at: T(2), heartbeat: T(0),
      page: { pdf: "bach__suite.pdf", page: 3, pages: 12 }, batch: { total: 10, done: 3, started: T(60) }, queue: ["a.pdf", "b.pdf"],
    }), NOW)!;
    expect(a.now).toMatch(/^Converting bach · suite \(page 3 of 12\)\. PDF 4 of 10 in this batch\. Started .+ \(18 min ago\), last step 2 min ago\.$/);
    expect(a.bar).toEqual([3, 10]);
    expect(a.next).toBe("Next: a, b");
    expect(a.stalled).toBeUndefined();
  });
  it("counts a long step and lists what's waiting, biggest first", () => {
    const a = pcActivity(status({
      state: "organizing", current: "moving and deleting pieces", since: T(5), progress_at: T(0), heartbeat: T(0),
      progress: { done: 120, total: 1100 }, waiting: { counts: { details: 3, original: 1050, convert: 1 }, convert: ["x__score"], at: T(0) },
    }), NOW)!;
    expect(a.now).toContain("Moving and deleting pieces: 120 of 1,100.");
    expect(a.bar).toEqual([120, 1100]);
    expect(a.waiting).toBe("Waiting: 1,050 moves and deletes, 3 detail edits, 1 PDF to convert.");
    expect(a.next).toBe("Next: x · score");
  });
  it("names the background job running while idle, and what the others have left", () => {
    const a = pcActivity(status({ job: { name: "pdfs", started: T(0.2) }, progress_at: T(0), background: { pdfs: 340, headers: 0, scan_check: 12 } }), NOW)!;
    expect(a.now).toMatch(/^Making PDFs from MusicXML\. Started .+ \(under a minute ago\)/);
    expect(a.background).toBe("Background: Making PDFs from MusicXML: 340 left · Grading scans: 12 left");
  });
  it("says it may be stuck when the heartbeat goes on but nothing moves", () => {
    const busy = { state: "organizing", current: "moving and deleting pieces", since: T(40), heartbeat: T(0) };
    expect(pcActivity(status({ ...busy, progress_at: T(25) }), NOW)!.stalled).toMatch(/^No progress for 25 min/);
    expect(pcActivity(status({ ...busy, progress_at: T(5) }), NOW)!.stalled).toBeUndefined();
    // a homr page can take a while: converting gets longer before the hint
    expect(pcActivity(status({ ...busy, state: "converting", progress_at: T(15) }), NOW)!.stalled).toBeUndefined();
    expect(pcActivity(status({ ...busy, state: "converting", progress_at: T(25) }), NOW)!.stalled).toBeDefined();
    // idle with nothing running is never stuck, and neither is a PC whose news is late (that's Google Drive)
    expect(pcActivity(status({ progress_at: T(60) }), NOW)!.stalled).toBeUndefined();
    expect(pcActivity(status({ ...busy, progress_at: T(40), heartbeat: T(30) }), NOW)!.stalled).toBeUndefined();
  });
  it("works with an older watcher that sends none of the new fields", () => {
    const a = pcActivity(status({ state: "organizing", current: "filing new downloads", heartbeat: T(0) }), NOW)!;
    expect(a).toMatchObject({ now: "Filing new downloads.", waiting: "", next: "", background: "" });
    expect(a.stalled).toBeUndefined();
  });
});

describe("the PC's four lanes (2026-12-18: conversions apart from everything else)", () => {
  const T = (min: number): string => new Date(NOW - min * 60_000).toISOString();
  const lane = (over: Record<string, unknown> = {}) => ({ state: "idle", running: true, heartbeat: T(0), progress_at: T(0), ...over });
  it("gives each lane its own line: converting, filing, ready, and one that isn't running", () => {
    const lines = pcLanes(status({
      heartbeat: T(0), state: "converting", mode: "lanes",
      lanes: {
        convert: lane({ state: "converting", current_files: ["bach__suite.pdf"], since: T(3), batch: { total: 4, done: 1, started: T(10) } }),
        import: lane({ state: "organizing", current: "filing new PDFs from inbox", since: T(0.5) }),
        edit: lane(),
        housekeeping: lane({ running: false, state: "stopped" }),
      },
    }), NOW);
    expect(lines.map((l) => [l.label, l.state])).toEqual([["Conversions", "busy"], ["Importing", "busy"], ["Editing data", "idle"], ["Housekeeping", "off"]]);
    expect(lines[0].what).toMatch(/^Converting bach · suite\. PDF 2 of 4 in this batch/);
    expect(lines[1].what).toMatch(/^Filing new PDFs from inbox\./);
    expect(lines[2].what).toBe("Ready.");
  });
  it("names a background job, a held lane, and a stuck one", () => {
    const lines = pcLanes(status({
      heartbeat: T(0), lanes: {
        convert: lane({ held: true }),
        housekeeping: lane({ job: { name: "scan_check", started: T(1) } }),
        edit: lane({ state: "deleting", current: "moving and deleting pieces", since: T(40), progress_at: T(30) }),
      },
    }), NOW);
    const by = Object.fromEntries(lines.map((l) => [l.name, l]));
    expect(by.convert.state).toBe("held");
    expect(by.housekeeping.what).toMatch(/^Grading scans\./);
    expect(by.edit.state).toBe("stalled");
  });
  it("is empty for a one-process watcher and for a PC that's off", () => {
    expect(pcLanes(status({ heartbeat: T(0) }), NOW)).toEqual([]);
    expect(pcLanes(status({ heartbeat: T(60 * 5), lanes: { edit: lane() } }), NOW)).toEqual([]);
  });
  it("takes each log line's lane tag off and keeps it", () => {
    const lines = logTail(["2026-12-18 05:32:37  starting the watcher in four lanes", "2026-12-18 05:32:38  [Conversions] 2 PDF(s) queued",
      "2026-12-18 05:32:39  [Editing data] couldn't rebuild library.json: busy"].join("\n"));
    expect(lines.map((l) => [l.lane, l.text, l.problem])).toEqual([
      ["", "starting the watcher in four lanes", false], ["Conversions", "2 PDF(s) queued", false],
      ["Editing data", "couldn't rebuild library.json: busy", true]]);
  });
});
