import { describe, expect, it } from "vitest";
import { scaleTempos } from "../src/core/tempo";
import { parseScore } from "../src/core/score";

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
