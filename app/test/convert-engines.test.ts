import { describe, expect, it } from "vitest";
import {
  DEFAULT_ENGINES,
  cleanEngineSettings,
  describeEngines,
  engineFile,
  enginesInUse,
  moveEngine,
  setEngineOn,
} from "../src/core/convert-engines";

describe("PDF conversion engine order (Settings)", () => {
  it("starts with homr first and only the first engine used", () => {
    expect(DEFAULT_ENGINES.order[0]).toBe("homr");
    expect(DEFAULT_ENGINES.fallback).toBe("off");
    expect(describeEngines(DEFAULT_ENGINES)).toBe("Your PC converts every PDF with homr. Poor scans are cleaned first.");
    expect(DEFAULT_ENGINES.off).toEqual(["flat"]); // the paid engine starts off
    expect(DEFAULT_ENGINES.cleanup && !DEFAULT_ENGINES.crosscheck).toBe(true);
  });

  it("cleans up anything saved: unknown engines out, every known one listed once", () => {
    const s = cleanEngineSettings({ order: ["legato", "oemer", "legato"], off: ["nope", "audiveris"], fallback: "sometimes" });
    expect(s.order).toEqual(["legato", "homr", "audiveris", "flat"]);
    expect(s.off).toEqual(["audiveris", "flat"]);
    expect(s.fallback).toBe("off");
    expect(cleanEngineSettings(null)).toEqual(DEFAULT_ENGINES);
  });

  it("reads a file with only the PC's fields (engines in use)", () => {
    const s = cleanEngineSettings({ engines: ["legato", "homr"], fallback: "review" });
    expect(s.order).toEqual(["legato", "homr", "audiveris", "flat"]);
    expect(enginesInUse(s)).toEqual(["legato", "homr"]);
  });

  it("always keeps one engine on", () => {
    const s = cleanEngineSettings({ order: ["homr", "legato", "audiveris", "flat"], off: ["homr", "legato", "audiveris", "flat"] });
    expect(enginesInUse(s)).toEqual(["homr"]);
    const one = setEngineOn(setEngineOn(DEFAULT_ENGINES, "legato", false), "audiveris", false);
    expect(setEngineOn(one, "homr", false)).toBe(one);
  });

  it("moves engines up and down, not past the ends", () => {
    const s = moveEngine(DEFAULT_ENGINES, "legato", -1);
    expect(s.order.slice(0, 2)).toEqual(["legato", "homr"]);
    expect(moveEngine(s, "legato", -1)).toBe(s);
    expect(moveEngine(s, "flat", 1)).toBe(s);
  });

  it("an engine added after settings were saved (Flat) arrives turned off", () => {
    const s = cleanEngineSettings({ order: ["homr", "legato", "audiveris"], off: [], fallback: "unreliable" });
    expect(s.order.at(-1)).toBe("flat");
    expect(enginesInUse(s)).toEqual(["homr", "legato", "audiveris"]);
    const on = setEngineOn(s, "flat", true);
    expect(cleanEngineSettings(engineFile(on))).toEqual(on); // turned on, it stays on
  });

  it("carries the cross-check choice to the PC, and always cleans poor scans", () => {
    const s = { ...DEFAULT_ENGINES, crosscheck: true };
    expect(engineFile(s)).toMatchObject({ crosscheck: true, cleanup: "auto" });
    expect(cleanEngineSettings({ cleanup: "off" }).cleanup).toBe(true); // an old "off" no longer turns it off
    expect(cleanEngineSettings(engineFile(s))).toEqual(s);
    expect(describeEngines(s)).toContain("read by a second engine");
  });

  it("writes what the PC reads: engines in use, first choice first", () => {
    const s = setEngineOn({ ...moveEngine(DEFAULT_ENGINES, "legato", -1), fallback: "unreliable" }, "audiveris", false);
    const file = engineFile(s, new Date("2026-12-06T12:00:00Z")) as Record<string, unknown>;
    expect(file).toMatchObject({ engines: ["legato", "homr"], fallback: "unreliable", updated: "2026-12-06T12:00:00.000Z" });
    expect(cleanEngineSettings(file)).toEqual(s); // and reads back the same on another device
  });

  it("says in one sentence what the PC will do", () => {
    const s = setEngineOn({ ...DEFAULT_ENGINES, fallback: "unreliable" }, "audiveris", false);
    expect(describeEngines(s)).toBe(
      "Your PC tries homr first. When its result looks likely to be wrong (or it fails), it tries Legato-2, and keeps whichever reading looks best. Poor scans are cleaned first.",
    );
    expect(describeEngines({ ...DEFAULT_ENGINES, fallback: "review" }, { homr: true, legato: true, audiveris: false })).toContain(
      "Audiveris isn't installed on your PC, so it's skipped.",
    );
    expect(describeEngines(DEFAULT_ENGINES, { homr: false })).toContain("isn't installed there");
  });
});
