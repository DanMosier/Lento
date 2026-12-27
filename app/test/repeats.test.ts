import { describe, expect, it } from "vitest";
import { analyze, DEFAULT_SETTINGS } from "../src/practice/analyze";
import { trackPitch } from "../src/practice/pitch";
import { coloredScore, worstPerNote } from "../src/practice/report";
import { inPlayedOrder, playOrder, repeatOrder } from "../src/core/repeats";
import { parseScore, REPEATS_READ_ONCE } from "../src/core/score";
import { render } from "./synth";

const left = (inner: string) => `<barline location="left">${inner}</barline>`;
const right = (inner: string) => `<barline location="right">${inner}</barline>`;
const FWD = left('<repeat direction="forward"/>');
const BACK = right('<repeat direction="backward"/>');
const first = (n: string) => left(`<ending number="${n}" type="start"/>`);
const back1 = (n: string) => right(`<ending number="${n}" type="stop"/><repeat direction="backward"/>`);
const STEPS = ["C", "D", "E", "F", "G", "A", "B"];

/** One bar of four quarters for each entry, holding that entry's barlines and signs. */
function xml(bars: string[], notes = (i: number) => [0, 1, 2, 3].map((k) => `<note><pitch><step>${STEPS[(i + 2 * k) % 7]}</step><octave>3</octave></pitch><duration>1</duration></note>`).join("")): string {
  const body = bars.map((extra, i) => {
    const [l, r] = [extra.match(/<barline location="left">.*?<\/barline>/)?.[0] ?? "", extra.replace(/<barline location="left">.*?<\/barline>/, "")];
    return `<measure number="${i + 1}">${l}${i ? "" : "<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><sound tempo=\"120\"/>"}${notes(i)}${r}</measure>`;
  });
  return `<score-partwise><part-list><score-part id="P1"><part-name>Cello</part-name></score-part></part-list><part id="P1">${body.join("")}</part></score-partwise>`;
}
const doc = (bars: string[]) => new DOMParser().parseFromString(xml(bars), "application/xml");
/** The order as printed bar numbers. */
const order = (bars: string[], from = 1, to = bars.length) => playOrder(doc(bars), bars.length, { repeats: true, jumps: true, from: from - 1, to: to - 1 }).map((m) => m + 1).join(" ");

/** Pickup, repeat from bar 2 with endings 4 and 5, then bars 6-8 with a first ending only. */
const MINUET = ["", FWD, "", first("1") + back1("1"), first("2") + right('<ending number="2" type="discontinue"/>'), FWD, first("1") + back1("1"), "", ""];

describe("the order measures are played in", () => {
  it("takes repeats with first and second endings, marked or not", () => {
    expect(order(MINUET)).toBe("1 2 3 4 2 3 5 6 7 6 8 9");
  });
  it("goes back to the start, or to after the last repeat, without a forward sign", () => {
    expect(order(["", BACK, "", BACK, ""])).toBe("1 2 1 2 3 4 3 4 5");
  });
  it("plays a passage from the middle of a repeat once, with its last ending", () => {
    expect(order(MINUET, 3, 6)).toBe("3 5 6");
    expect(order(MINUET, 2, 5)).toBe("2 3 4 2 3 5");
    expect(order(MINUET, 4, 5)).toBe("4 5");
    expect(order(MINUET, 4, 4)).toBe("4");
    expect(order(MINUET, 3, 4)).toBe("3 4");
  });
  it("plays a D.C. al Fine without the repeats, and a D.S. al Coda", () => {
    expect(order(["", '<sound fine="yes"/>' + BACK, "", BACK + '<sound dacapo="yes"/>'])).toBe("1 2 1 2 3 4 3 4 1 2");
    expect(order(["", '<sound segno="s"/>', '<sound tocoda="c"/>', '<sound dalsegno="s"/>', '<sound coda="c"/>'])).toBe("1 2 3 4 2 3 5");
  });
  it("is nothing special for a passage with no repeat in it", () => {
    expect(repeatOrder(doc(MINUET), 9, 7, 8)).toBeNull();
    expect(repeatOrder(doc(["", ""]), 2, 0, 1)).toBeNull();
    expect(repeatOrder(doc(MINUET), 9, 0, 8)).toHaveLength(12);
  });
});

describe("a score in played order", () => {
  const score = () => parseScore(xml(MINUET));
  const played = () => {
    const s = score();
    return inPlayedOrder(s, repeatOrder(s.doc, 9, 0, 8)!);
  };

  it("has every note at the time it's played, and knows its place on the page", () => {
    const p = played();
    expect(p.notes).toHaveLength(48);
    expect(p.totalBeats).toBe(48);
    expect(p.measures.join(" ")).toBe("1 2 3 4 2 3 5 6 7 6 8 9");
    expect(p.notes[16]).toMatchObject({ beat: 16, startSec: 8, measure: "2", measureIndex: 1, writtenIndex: 4, index: 16 });
    expect(p.writtenBeat(17.5)).toBe(5.5);
    expect(p.writtenBeat(15.999)).toBeLessThanOrEqual(16); // in the first ending until the very end
    expect(p.playedBeat(5)).toBe(5);
    expect(p.playedBeat(5, 18)).toBe(17); // the second time round
    expect(p.warnings).not.toContain(REPEATS_READ_ONCE);
  });

  it("holds a fermata each time it comes round", () => {
    const s = parseScore(xml(["", BACK], (i) => `<note><pitch><step>C</step><octave>3</octave></pitch><duration>4</duration>${i ? "<notations><fermata/></notations>" : ""}</note>`));
    const p = inPlayedOrder(s, [0, 1, 0, 1]);
    p.setHolds({ fermata: 2, caesura: 0 });
    expect(p.notes.map((n) => n.startSec)).toEqual([0, 2, 6, 8]);
    expect(p.secondsAt(16)).toBeCloseTo(12);
    expect(p.heldBeat(8)).toBeCloseTo(12);
  });

  it("changes tempo back when it goes back", () => {
    const s = parseScore(xml(["", '<sound tempo="60"/>', BACK]).replace('<measure number="2">', '<measure number="2"><sound tempo="60"/>'));
    const p = inPlayedOrder(s, [0, 1, 0, 1]);
    expect(p.secondsAt(8)).toBeCloseTo(6);
    expect(p.secondsAt(12)).toBeCloseTo(8);
    expect(p.tempos.filter(([b]) => b === 8)).toEqual([[8, 120]]);
  });

  it("checks a take played with the repeats, and shows a note at its worst", () => {
    const s = score();
    const p = inPlayedOrder(s, repeatOrder(s.doc, 9, 0, 8)!);
    const right = analyze(p, trackPitch(render(p), 440), DEFAULT_SETTINGS);
    expect(right.results.filter((r) => r.status === "in_tune").length).toBeGreaterThanOrEqual(46);
    const a = { ...right, score: s };
    a.results.forEach((r) => (r.status = "in_tune"));
    a.results[17] = { ...a.results[17], status: "missed" }; // bar 2's second note, the second time
    expect(worstPerNote(a)).toHaveLength(36);
    coloredScore(a);
    expect(s.notes[5].elements[0].getAttribute("color")).toBe("#8E44AD");
    expect(s.notes[4].elements[0].getAttribute("color")).toBe("#2E9E44");
  });
});
