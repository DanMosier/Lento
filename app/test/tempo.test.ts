import { describe, expect, it } from "vitest";
import { bpmLimits, scaleTempos, speedFor } from "../src/core/tempo";
import { parseScore, partXml } from "../src/core/score";

const n = `<note><pitch><step>C</step><octave>3</octave></pitch><duration>4</duration><type>whole</type></note>`;
const head = `<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><part-list>
<score-part id="P1"><part-name>Violin</part-name></score-part><score-part id="P2"><part-name>Cello</part-name></score-part></part-list>`;
const attrs = `<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>`;
const doc = (xml: string) => new DOMParser().parseFromString(xml, "application/xml");

/** Two parts; the first has the tempo marks: ♩ = 72 (with sound tempo) at m. 1, a dotted half = 40 at m. 2, and a bare sound tempo at m. 3. */
function withTempos(): Document {
  const p1 = `<part id="P1">
<measure number="1">${attrs}<direction placement="above"><direction-type><words>Allegro</words></direction-type><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>72</per-minute></metronome></direction-type><sound tempo="72"/></direction>${n}</measure>
<measure number="2"><direction><direction-type><metronome><beat-unit>half</beat-unit><beat-unit-dot/><per-minute>c. 40</per-minute></metronome></direction-type></direction>${n}</measure>
<measure number="3"><sound tempo="100"/>${n}</measure>
<measure number="4"><direction><direction-type><words>rit.</words></direction-type></direction>${n}</measure></part>`;
  const p2 = `<part id="P2">${[1, 2, 3, 4].map((i) => `<measure number="${i}">${i === 1 ? attrs : ""}${n}</measure>`).join("")}</part>`;
  return doc(`${head}${p1}${p2}</score-partwise>`);
}

describe("scaleTempos", () => {
  it("scales every sound tempo and metronome number, keeping words", () => {
    const d = withTempos();
    expect(scaleTempos(d, 0.85)).toBe(4);
    const pm = Array.from(d.getElementsByTagName("per-minute")).map((e) => e.textContent);
    expect(pm).toEqual(["61", "c. 34"]);
    const st = Array.from(d.getElementsByTagName("sound")).map((e) => e.getAttribute("tempo"));
    expect(st).toEqual(["61", "85"]);
    const words = Array.from(d.getElementsByTagName("words")).map((e) => e.textContent);
    expect(words).toEqual(["Allegro", "rit."]);
  });

  it("keeps the tempo changes in proportion when played", () => {
    const d = withTempos();
    const before = parseScore(d, "P1").tempos.map(([, bpm]) => bpm);
    scaleTempos(d, 1.5);
    const after = parseScore(d, "P1").tempos.map(([, bpm]) => bpm);
    expect(after).toEqual([108, 180, 150]); // the dotted half = 40 is 120 quarters a minute
    after.forEach((bpm, i) => expect(bpm / before[i]).toBeCloseTo(1.5, 1));
  });

  it("adds a tempo to a score without one, heard in every part", () => {
    const d = doc(`${head}<part id="P1"><measure number="1">${attrs}${n}</measure></part><part id="P2"><measure number="1">${attrs}${n}</measure></part></score-partwise>`);
    expect(parseScore(d, "P2").tempos[0][1]).toBe(90);
    scaleTempos(d, 0.5);
    expect(parseScore(d, "P1").tempos[0][1]).toBe(45);
    expect(parseScore(d, "P2").tempos[0][1]).toBe(45);
    expect(d.getElementsByTagName("per-minute")[0].textContent).toBe("45");
    expect(parseScore(d, "P2").notes).toHaveLength(1);
  });

  it("rejects a factor that isn't a speed", () => {
    expect(() => scaleTempos(withTempos(), 0)).toThrow();
  });
});

describe("tempo marks from every part", () => {
  it("plays the cello part at the tempo written only in the first part", () => {
    const d = withTempos();
    const cello = parseScore(d, "P2");
    expect(cello.tempos).toEqual(parseScore(d, "P1").tempos);
    expect(cello.tempos[0]).toEqual([0, 72]);
    expect(cello.warnings.join(" ")).not.toMatch(/No tempo/);
  });

  it("keeps the whole score's tempo for a copy of just the cello part (transposed or clef views)", () => {
    const d = withTempos();
    const copy = doc(partXml(d, ["P2"]));
    expect(parseScore(copy, "P2").tempos).toEqual([[0, 90]]); // the copy alone has no tempo
    expect(parseScore(copy, "P2", undefined, undefined, d).tempos).toEqual(parseScore(d, "P1").tempos);
  });

  it("places a mark that sits after notes inside a measure", () => {
    const p1 = `<part id="P1"><measure number="1">${attrs}<note><pitch><step>C</step><octave>3</octave></pitch><duration>2</duration><type>half</type></note><direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>120</per-minute></metronome></direction-type></direction><note><pitch><step>C</step><octave>3</octave></pitch><duration>2</duration><type>half</type></note></measure></part>`;
    const p2 = `<part id="P2"><measure number="1">${attrs}${n}</measure></part>`;
    const s = parseScore(doc(`${head}${p1}${p2}</score-partwise>`), "P2");
    expect(s.tempos).toEqual([
      [0, 120],
      [2, 120],
    ]);
  });

  it("uses a usual speed for a tempo word when the score has no number", () => {
    const p1 = `<part id="P1"><measure number="1">${attrs}<direction><direction-type><words>Larghetto</words></direction-type></direction>${n}</measure></part>`;
    const p2 = `<part id="P2"><measure number="1">${attrs}${n}</measure></part>`;
    const s = parseScore(doc(`${head}${p1}${p2}</score-partwise>`), "P2");
    expect(s.tempos).toEqual([[0, 60]]);
    expect(s.warnings.join(" ")).toMatch(/60 quarter notes per minute for "Larghetto"/);
  });

  it("reads a tempo word in the title when nothing is written", () => {
    const p1 = `<part id="P1"><measure number="1">${attrs}${n}</measure></part>`;
    const s = parseScore(doc(`${head}${p1}</score-partwise>`), "P1", "Serenade mvt 4 Allegretto");
    expect(s.tempos).toEqual([[0, 108]]);
  });

  it("saves a first tempo from the speed shown, not 90", () => {
    const p1 = `<part id="P1"><measure number="1">${attrs}${n}</measure></part>`;
    const d = doc(`${head}${p1}</score-partwise>`);
    scaleTempos(d, 2, 60);
    expect(parseScore(d, "P1").tempos).toEqual([[0, 120]]);
  });
});

describe("choosing a speed in beats a minute", () => {
  it("is the share of the written tempo", () => {
    expect(speedFor("54", 90)).toBeCloseTo(0.6);
    expect(speedFor(90, 90)).toBe(1);
  });
  it("counts the written tempo as shown, rounded, as exactly as written", () => expect(speedFor(73, 72.6)).toBe(1));
  it("stays within 10% to 200%, on whole beats", () => {
    expect(bpmLimits(72)).toEqual({ min: 8, max: 144 });
    expect(speedFor(500, 72)).toBe(2);
    expect(speedFor(1, 72)).toBeCloseTo(8 / 72);
  });
  it("is null for something that isn't a number", () => {
    expect(speedFor("", 72)).toBeNull();
    expect(speedFor("fast", 72)).toBeNull();
  });
});
