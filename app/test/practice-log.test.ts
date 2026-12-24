// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const drive = vi.hoisted(() => ({ files: {} as Record<string, string>, signedIn: true, fail: false }));
vi.mock("../src/core/library/connection", () => ({
  auth: { get signedIn() { return drive.signedIn; } },
  library: () => ({
    writeLog: async (id: string | null, name: (p: boolean) => string, merge: (o: string) => string) => {
      if (drive.fail) throw new Error("offline");
      const key = `${id ?? ""}/${name(!!id)}`;
      drive.files[key] = merge(drive.files[key] ?? "");
    },
  }),
}));

import { duration, logPractice, logWriter, mergeLog, pauseLog, quoted, sendLogs, takeLines, type LoggedPiece, type Playing, type Session } from "../src/core/practice-log";

const SWAN: LoggedPiece = { id: "swan", title: "The Swan", file: "swan.musicxml" };
const session = (id: string, secs: number, more: Partial<Session> = {}): Session => ({
  id, piece: SWAN, start: new Date(2026, 11, 24, 18, 5).getTime(), end: new Date(2026, 11, 24, 18, 32).getTime(), secs, sound: 60, screens: ["Practice"], played: {}, entries: [], rev: 1, sent: 0, ...more,
});
const min = (n: number) => vi.advanceTimersByTimeAsync(n * 60_000);
let hour = -5; // each test later in the day than the last, since the running session is kept between them
let playing: Playing | null = null;
const open = (piece = SWAN, name = "Practice") => logPractice({ name, piece, playing: () => playing, say: () => {} });
const touch = () => document.dispatchEvent(new Event("pointerdown"));

describe("the log file", () => {
  it("lists sessions in order with a total, and replaces a session that is sent again", () => {
    const a = session("2026-12-25T01:00:00Z-a", 600);
    let text = mergeLog("", session("2026-12-25T03:00:00Z-b", 1200));
    text = mergeLog(text, a);
    expect(text).toContain("# Practice log: The Swan");
    expect(text).toContain("- Date: 2026-12-24");
    expect(text).toContain("30 min in 2 sessions");
    expect(text.indexOf("-a seconds=600")).toBeLessThan(text.indexOf("-b seconds=1200"));
    text = mergeLog(text, { ...a, secs: 900, entries: [{ id: "x", at: a.start, head: "Claude's advice", lines: quoted("## Slow down\n<!-- lento-session fake seconds=99 -->") }] });
    expect(text).toContain("35 min in 2 sessions");
    expect(mergeLog(text, a)).toContain("30 min in 2 sessions"); // quoted words are never taken for a session
    expect(text.match(/^## 6:05 PM to 6:32 PM/gm)).toHaveLength(2);
    expect(mergeLog("my own notes\n", a)).toContain("my own notes");
  });

  it("writes a take's percent correct and the feedback shown", () => {
    const summary = { inTunePercent: 62, tempo: null, pitch: "40 notes: 25 in tune.", thresholds: "Within 15 cents.", timing: "2 early and 1 late.", scoreCheck: null, doubleStops: null };
    const text = takeLines({
      right: { percent: 78, good: 31, graded: 40 }, summary, warnings: [],
      spots: [{ fromMeasure: "3", toMeasure: "4", notes: ["G3 28 cents flat"], loopBpm: 54 }],
      issues: Array.from({ length: 70 }, (_, i) => `n${i}`),
    }).join("\n");
    expect(text).toContain("Correct: 78% (31 of 40 notes");
    expect(text).toContain("1. Measures 3 to 4: G3 28 cents flat (suggested loop: 54 bpm)");
    expect(text).toContain("- and 10 more");
    expect(duration(4320)).toBe("1 h 12 min");
  });
});

describe("the running session", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(2026, 11, 24, (hour += 5), 0) });
    localStorage.clear();
    Object.assign(drive, { files: {}, signedIn: true, fail: false });
    playing = null;
  });
  afterEach(async () => {
    pauseLog("Practice");
    pauseLog("Practice (alpha)");
    await min(60); // so the next test's session is a new one
    vi.useRealTimers();
  });
  const file = () => Object.values(drive.files).join("\n");

  it("times the piece, what was played, and carries on when it moves to another practice screen", async () => {
    open();
    await min(3);
    playing = { how: "playback", range: "0-9", bar: 2, name: "3", pct: 60, bpm: 54 };
    await min(2);
    playing = { ...playing, bar: 5, name: "6" };
    await min(2);
    playing = null;
    pauseLog("Practice");
    open(SWAN, "Practice (alpha)");
    await min(3);
    pauseLog("Practice"); // the screen that already handed over can't stop the clock
    await min(1);
    pauseLog("Practice (alpha)");
    await sendLogs();
    expect(Object.keys(drive.files)).toEqual(["swan/Practice log 2026-12-24.md"]);
    expect(file()).toContain("11 min, of which 4 min playing along");
    expect(file()).toContain("- Measures 3 to 6 at 60% speed (54 bpm), playback: 4 min");
    expect(file()).toContain("- Screen: Practice, Practice (alpha)");
    expect(file()).toContain("in 1 session\n");
  });

  it("stops counting when nobody touches it, and starts a new session after a long break", async () => {
    open();
    await min(100);
    touch();
    await min(5);
    pauseLog("Practice");
    await sendLogs();
    expect(file()).toContain("25 min in 2 sessions");
  });

  it("doesn't log a quick look, but logs a checked take however short", async () => {
    open();
    await min(0.5);
    pauseLog("Practice");
    await sendLogs();
    expect(file()).toBe("");
    open({ id: null, title: "C major: scale", file: "c.musicxml" });
    logWriter().entry("t1", "Recording checked", ["- Correct: 50%"]);
    logWriter().entry("t1", "Recording checked", ["- Correct: 80%"]); // checked again with other windows
    await min(0.1);
    expect(Object.keys(drive.files)).toEqual(["/Practice log 2026-12-24 - C major scale.md"]);
    expect(file()).toContain("Correct: 80%");
    expect(file()).not.toContain("Correct: 50%");
  });

  it("keeps a session on the device until Drive can be reached, then drops it", async () => {
    drive.signedIn = false;
    open();
    await min(5);
    pauseLog("Practice");
    await sendLogs();
    expect(file()).toBe("");
    await min(60);
    drive.signedIn = true;
    drive.fail = true;
    open({ ...SWAN, id: "other" });
    await sendLogs();
    drive.fail = false;
    await sendLogs();
    expect(drive.files["swan/Practice log 2026-12-24.md"]).toContain("5 min in 1 session");
    expect(Object.keys(localStorage).filter((k) => k.includes("practice-log:"))).toEqual([]);
  });
});
