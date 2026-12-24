import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanBpm, Metronome, TapTempo } from "../src/core/metronome";

describe("tempo", () => {
  it("stays within the limits", () => {
    expect([cleanBpm("72"), cleanBpm(5), cleanBpm(999), cleanBpm(59.6)]).toEqual([72, 20, 300, 60]);
    expect(cleanBpm("", 96)).toBe(96); // an emptied box keeps the tempo it had
  });
  it("is worked out from taps, and starts again after a pause", () => {
    const t = new TapTempo();
    expect(t.tap(1000)).toBeNull();
    expect(t.tap(1500)).toBe(120);
    expect(t.tap(2020)).toBe(118);
    expect(t.tap(9000)).toBeNull();
    expect(t.tap(10000)).toBe(60);
  });
});

describe("Metronome", () => {
  /** An audio clock driven by the fake timers, which writes down each click's time and pitch. */
  function fakeAudio() {
    const clicks: { t: number; hz: number }[] = [];
    const node = () => ({ connect: (n: unknown) => n, disconnect: () => undefined });
    const param = () => ({ setValueAtTime() {}, exponentialRampToValueAtTime() {} });
    const t0 = Date.now();
    const ctx = {
      state: "running",
      get currentTime() {
        return (Date.now() - t0) / 1000;
      },
      createGain: () => ({ ...node(), gain: param() }),
      createOscillator: () => {
        const osc = { ...node(), frequency: { value: 0 }, start: (t: number) => clicks.push({ t, hz: osc.frequency.value }), stop() {} };
        return osc;
      },
    };
    return { ctx: ctx as unknown as AudioContext, clicks };
  }
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("clicks evenly, with the first beat of each bar accented", () => {
    const { ctx, clicks } = fakeAudio();
    const seen: boolean[] = [];
    const m = new Metronome(ctx, (first) => seen.push(first));
    m.set(120, 3);
    m.start();
    vi.advanceTimersByTime(2900);
    m.stop();
    const booked = clicks.length;
    vi.advanceTimersByTime(2000);
    expect(clicks.length).toBe(booked); // silent once stopped
    clicks.slice(1).forEach((c, i) => expect(c.t - clicks[i].t).toBeCloseTo(0.5, 6));
    expect(clicks.slice(0, 6).map((c) => c.hz === 3520)).toEqual([true, false, false, true, false, false]);
    expect(seen).toEqual([true, false, false, true, false, false]);
  });

  it("changes tempo while it runs, and skips the beats missed in a freeze", () => {
    const { ctx, clicks } = fakeAudio();
    const m = new Metronome(ctx);
    m.set(60, 1);
    m.start();
    vi.advanceTimersByTime(1500);
    m.set(120, 1);
    vi.advanceTimersByTime(2000);
    expect(clicks[clicks.length - 1].t - clicks[clicks.length - 2].t).toBeCloseTo(0.5, 6);
    const before = clicks.length;
    vi.setSystemTime(Date.now() + 10_000);
    vi.advanceTimersByTime(50);
    expect(clicks.length - before).toBeLessThanOrEqual(1);
    m.stop();
  });
});
