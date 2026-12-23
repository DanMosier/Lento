// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { mergeLive, packTiming, parseLive, unpackTiming, emptyLive } from "../src/play-live/live-file";
import { beatLengths, detour, goTo, hasRepeats, nextPlace, nudgeTap, packRoute, setTap, shiftTaps, Timeline, unpackRoute, writtenRoute, type ScoreTime, type Tap } from "../src/play-live/sync";

/** A score of `n` 4/4 measures at 60 beats a minute, so a written second is a beat. */
const score = (n: number): ScoreTime => ({ measureStarts: Array.from({ length: n }, (_, i) => i * 4), totalBeats: n * 4, secondsAt: (b) => b });
const straight = (n: number) => Array.from({ length: n }, (_, i) => i);
const tap = (at: number, t: number, beat = 0): Tap => ({ at, beat, t });

/** Measures given by what's on their barlines: "[" start repeat, "]" end repeat, "1"/"2"/"12" an ending starts, "." it stops. */
function doc(bars: string[], time = "<time><beats>4</beats><beat-type>4</beat-type></time>"): Document {
  const xml = bars.map((b, i) => {
    const num = b.replace(/[^0-9]/g, "");
    const left = `${num ? `<ending number="${num.split("").join(",")}" type="start"/>` : ""}${b.includes("[") ? '<repeat direction="forward"/>' : ""}`;
    const right = `${b.includes(".") ? '<ending number="1" type="stop"/>' : ""}${b.includes("]") ? '<repeat direction="backward"/>' : ""}`;
    return `<measure number="${i + 1}">${i ? "" : `<attributes>${time}</attributes>`}<barline location="left">${left}</barline><barline location="right">${right}</barline></measure>`;
  });
  return new DOMParser().parseFromString(`<score-partwise><part id="P1">${xml.join("")}</part></score-partwise>`, "application/xml");
}

describe("the order the measures are played in", () => {
  const route = (bars: string[], repeats = true) => writtenRoute(doc(bars), bars.length, repeats).map((m) => m + 1);
  it("takes repeats, from the start or from a start-repeat sign", () => {
    expect(route(["", "]", ""])).toEqual([1, 2, 1, 2, 3]);
    expect(route(["", "[", "]", "[", "]"])).toEqual([1, 2, 3, 2, 3, 4, 5, 4, 5]);
    expect(route(["", "]", "", "]"])).toEqual([1, 2, 1, 2, 3, 4, 3, 4]);
  });
  it("takes first and second endings", () => {
    expect(route(["", "1].", "2.", ""])).toEqual([1, 2, 1, 3, 4]);
    expect(route(["", "12].", "3.", ""])).toEqual([1, 2, 1, 2, 1, 3, 4]);
    expect(route(["", "1].", "2.", "", "]"])).toEqual([1, 2, 1, 3, 4, 5, 4, 5]);
    expect(route(["", "1].", "2]."])).toEqual([1, 2, 1, 3]); // a stray repeat sign on the last ending
  });
  it("plays straight through without repeats, skipping first endings", () => {
    expect(route(["", "1].", "2.", ""], false)).toEqual([1, 3, 4]);
    expect(route(["", "]", ""], false)).toEqual([1, 2, 3]);
    expect(hasRepeats(doc(["", ""]))).toBe(false);
  });
  it("packs into runs and back", () => {
    const r = [0, 1, 2, 0, 1, 2, 3, 7];
    expect(packRoute(r)).toEqual([[0, 2], [0, 3], [7, 7]]);
    expect(unpackRoute(packRoute(r))).toEqual(r);
  });
  it("follows a performer who leaves the route", () => {
    expect(detour([0, 1, 2, 3], [0, 1, 2, 3], 2, 0)).toEqual([0, 1, 0, 1, 2, 3]);
  });
});

describe("what to tap next", () => {
  const s = score(4);
  it("goes by beats, measures or several measures, and stops at the end", () => {
    const len = beatLengths(doc(["", "", "", ""]), 4);
    const r = straight(4);
    expect(nextPlace(r, s, len, { at: 0, beat: 3 }, "beat")).toEqual({ at: 1, beat: 0 });
    expect(nextPlace(r, s, len, { at: 0, beat: 0 }, "beat")).toEqual({ at: 0, beat: 1 });
    expect(nextPlace(r, s, len, { at: 0, beat: 0 }, 2)).toEqual({ at: 2, beat: 0 });
    expect(nextPlace(r, s, len, { at: 2, beat: 0 }, 2)).toBeNull();
  });
  it("always taps where the music jumps back", () => {
    expect(nextPlace([0, 1, 0, 1, 2], s, [1, 1, 1, 1], { at: 0, beat: 0 }, 4)).toEqual({ at: 2, beat: 0 });
  });
  it("feels 6/8 in dotted quarters", () => {
    expect(beatLengths(doc([""], "<time><beats>6</beats><beat-type>8</beat-type></time>"), 1)).toEqual([1.5]);
    expect(beatLengths(doc([""], "<time><beats>3</beats><beat-type>8</beat-type></time>"), 1)).toEqual([0.5]);
  });
});

describe("matching the video to the score", () => {
  it("lets each measure last as long as the performer took", () => {
    const tl = new Timeline(score(4), straight(4), [tap(0, 10), tap(1, 14), tap(2, 22), tap(3, 26)]);
    expect(tl.placeAt(12)).toMatchObject({ at: 0 });
    expect(tl.placeAt(12)!.beat).toBeCloseTo(2, 3);
    expect(tl.placeAt(18)!.at).toBe(1); // this measure was slowed to half speed
    expect(tl.placeAt(18)!.beat).toBeCloseTo(2, 3);
    expect(tl.timeOf({ at: 1, beat: 3 })).toBeCloseTo(20, 6);
    expect(tl.placeAt(9)).toBeNull(); // the introduction
    expect(tl.placeAt(26 + 60)).toBeNull(); // the applause
  });
  it("fills in measures between taps, and carries on after the last one", () => {
    const tl = new Timeline(score(8), straight(8), [tap(0, 0), tap(4, 32)]); // half speed
    expect(tl.timeOf({ at: 2, beat: 0 })).toBeCloseTo(16, 6);
    expect(tl.timeOf({ at: 6, beat: 0 })).toBeCloseTo(48, 6);
  });
  it("knows a repeated measure's two times apart", () => {
    const tl = new Timeline(score(3), [0, 1, 0, 1, 2], [tap(0, 0), tap(2, 10), tap(4, 20)]);
    expect(tl.visits(1)).toEqual([1, 3]);
    expect(tl.nearestVisit(1, 14)).toBe(3);
    expect(tl.beatOf(tl.placeAt(12.5)!)).toBeCloseTo(2, 3); // the second time through measure 1
    expect(new Timeline(score(3), [0, 1], []).timeOf({ at: 0, beat: 0 })).toBeNull();
  });
  it("gives there and back the same place, at any tempo change", () => {
    const s: ScoreTime = { measureStarts: [0, 4, 8], totalBeats: 12, secondsAt: (b) => (b < 6 ? b : 6 + (b - 6) * 2) };
    const tl = new Timeline(s, straight(3), [tap(0, 1), tap(1, 7), tap(2, 15)]);
    for (const p of [{ at: 0, beat: 1 }, { at: 1, beat: 3 }, { at: 2, beat: 2.5 }]) {
      const q = tl.placeAt(tl.timeOf(p)!)!;
      expect(q.at).toBe(p.at);
      expect(q.beat).toBeCloseTo(p.beat, 3);
    }
  });
});

describe("changing taps", () => {
  const taps = [tap(0, 0), tap(1, 4), tap(2, 8), tap(3, 12)];
  it("replaces a tap, and drops older ones it contradicts", () => {
    expect(setTap(taps, tap(1, 5))).toEqual([tap(0, 0), tap(1, 5), tap(2, 8), tap(3, 12)]);
    expect(setTap(taps, tap(1, 9))).toEqual([tap(0, 0), tap(1, 9), tap(3, 12)]);
    expect(setTap(taps, tap(3, 3))).toEqual([tap(0, 0), tap(3, 3)]);
  });
  it("nudges one between its neighbours, and shifts all no earlier than the start", () => {
    expect(nudgeTap(taps, 1, 0.05)[1].t).toBeCloseTo(4.05, 6);
    expect(nudgeTap(taps, 1, 100)[1].t).toBeCloseTo(7.98, 6);
    expect(shiftTaps(taps, -1)[0].t).toBe(0);
    expect(shiftTaps(taps, 1)[3].t).toBe(13);
  });
});

describe("saying where the performer goes", () => {
  const written = [0, 1, 0, 1, 2, 3];
  const s = score(4);
  it("moves on along the route when that fits the time that passed", () => {
    const tl = new Timeline(s, written, [tap(0, 0), tap(1, 4)]);
    expect(goTo(tl, written, { at: 2, beat: 0 }, 2, 14)).toEqual({ route: written, next: { at: 4, beat: 0 } });
  });
  it("leaves out a repeat that wasn't played", () => {
    const tl = new Timeline(score(40), [...straight(20), ...straight(40)], [tap(0, 0), tap(19, 76)]);
    const w = tl.route;
    expect(goTo(tl, w, { at: 20, beat: 0 }, 20, 79)).toEqual({ route: straight(40), next: { at: 20, beat: 0 } });
  });
  it("goes back for a repeat that isn't written", () => {
    const tl = new Timeline(s, straight(4), [tap(0, 0), tap(1, 4)]);
    expect(goTo(tl, straight(4), { at: 2, beat: 0 }, 0, 7)).toEqual({ route: [0, 1, 0, 1, 2, 3], next: { at: 2, beat: 0 } });
  });
});

describe("the saved file", () => {
  const timing = (updated: string, t = 1) => ({ ...packTiming([0, 1, 0, 1], [tap(0, t), tap(2, 9.12345)], 2), updated });
  it("comes back as it was saved", () => {
    const f = { ...emptyLive("a.musicxml"), updated: "2026", videos: { abc: timing("2026") } };
    const back = parseLive(JSON.parse(JSON.stringify(f)))!;
    expect(back).toEqual(f);
    expect(unpackTiming(back.videos.abc)).toEqual({ route: [0, 1, 0, 1], taps: [tap(0, 1), tap(2, 9.123)] });
  });
  it("ignores anything that isn't one, and broken entries", () => {
    for (const bad of [null, 3, {}, { format: "lento-marks" }]) expect(parseLive(bad)).toBeNull();
    const f = { ...emptyLive("a"), videos: { x: { route: [[0, 9]], taps: [], measures: 2 }, y: { route: [[0, 1]], taps: [[7, 0, 1], [0, 0, "1"], [1, 0, 2]], measures: 2 } } };
    expect(Object.keys(parseLive(f)!.videos)).toEqual(["y"]);
    expect(parseLive(f)!.videos.y.taps).toEqual([[1, 0, 2]]);
  });
  it("joins two devices' copies, the newer timing of each video", () => {
    const a = { ...emptyLive("s"), updated: "3", video: "v", insteadOf: "", videos: { one: timing("1", 5), two: timing("3") } };
    const b = { ...emptyLive("s"), updated: "2", videos: { one: timing("2", 6) } };
    const m = mergeLive(a, b)!;
    expect(m.video).toBe("v");
    expect(m.videos.one.taps[0][2]).toBe(6);
    expect(Object.keys(m.videos).sort()).toEqual(["one", "two"]);
    expect(mergeLive(null, b)).toBe(b);
  });
});
