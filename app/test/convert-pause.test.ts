import { describe, expect, it } from "vitest";
import { pauseState } from "../src/convert/queue";
import { cancelFileName, type PcStatus } from "../src/core/library/model";

const NOW = Date.parse("2026-12-17T09:00:00Z");
const pc = (beatMinAgo: number, paused: boolean): PcStatus => ({
  pc: "PC",
  state: "idle",
  heartbeat: new Date(NOW - beatMinAgo * 60_000).toISOString(),
  interval_s: 30,
  queue: [],
  current: null,
  results: [],
  ...(paused ? { paused: { since: "", waiting: 3 } } : {}),
});
const ask = (paused: boolean, minAgo: number) => ({ paused, at: new Date(NOW - minAgo * 60_000).toISOString() });

describe("pause state in the Queue", () => {
  it("follows the PC when nothing was pressed here", () => {
    expect(pauseState(pc(0, true), null, NOW)).toEqual({ paused: true, pending: false, keep: false });
    expect(pauseState(null, null, NOW).paused).toBe(false);
  });
  it("shows a press as pending until the PC reports the same after it", () => {
    expect(pauseState(pc(2, false), ask(true, 1), NOW)).toEqual({ paused: true, pending: true, keep: true }); // PC's last word is older
    expect(pauseState(pc(0, false), ask(true, 1), NOW).pending).toBe(true); // newer, but Drive hasn't brought the note yet
    expect(pauseState(pc(0, true), ask(true, 1), NOW)).toEqual({ paused: true, pending: false, keep: false });
    expect(pauseState(pc(0, false), ask(false, 1), NOW)).toEqual({ paused: false, pending: false, keep: false }); // resumed
  });
  it("stays pending while the PC is off, but drops a press the PC ignored for 30 min", () => {
    expect(pauseState(pc(120, false), ask(true, 60), NOW).pending).toBe(true);
    expect(pauseState(pc(0, false), ask(true, 40), NOW)).toEqual({ paused: false, pending: false, keep: false });
  });
});

it("cancel notes get a name of their own each time, with no __ (not counted as a waiting request)", () => {
  const n = cancelFileName(new Date("2026-12-17T09:00:01.234Z"));
  expect(n).toBe("_cancel_20261217T090001234Z.json");
  expect(n.includes("__")).toBe(false);
});
