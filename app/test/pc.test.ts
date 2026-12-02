import { describe, expect, it } from "vitest";
import { ago, FEATURES, pcSummary } from "../src/core/pc";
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
    expect(s.text).toContain("CELLO-PC is on and watching (checked just now)");
  });
  it("says it's busy while converting", () => {
    expect(pcSummary(status({ state: "converting", batch: { total: 2, done: 0, started: "2026-12-01T11:58:00Z" } }), NOW).state).toBe("busy");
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
  it("lists Convert PDF as needing the PC, and Practice, Tuner and Exercises as this device only", () => {
    const needs = Object.fromEntries(FEATURES.map((f) => [f.name, f.needs]));
    expect(needs["Convert PDF"]).toContain("pc");
    for (const n of ["Practice", "Tuner", "Exercises"]) expect(needs[n]).toEqual(["device"]);
  });
});
