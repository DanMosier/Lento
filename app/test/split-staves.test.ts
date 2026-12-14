import { describe, expect, it } from "vitest";
import { hasTwoStaves, serialize, splitPart, staves, unknownParts } from "../src/convert/fixes";
import { parseScore } from "../src/core/score";

const note = (step: string, octave: number, duration: number, staff: number, voice: number, chord = false) =>
  `<note>${chord ? "<chord/>" : ""}<pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>${duration}</duration><voice>${voice}</voice><type>quarter</type><staff>${staff}</staff></note>`;

const FIRST =
  `<attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time>` +
  `<staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>` +
  `<direction><direction-type><dynamics><p/></dynamics></direction-type><staff>2</staff></direction>` +
  note("C", 5, 2, 1, 1) + note("E", 5, 2, 1, 1) + `<backup><duration>4</duration></backup>` +
  note("C", 3, 1, 2, 5) + note("G", 3, 1, 2, 5, true) + note("D", 3, 3, 2, 5);
const SECOND = note("D", 5, 4, 1, 1) + `<barline location="right"><bar-style>light-heavy</bar-style></barline>`;

// a cello part and the two staves homr took for a piano
function score(): Document {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0"><part-list>
<score-part id="P1"><part-name>Cello</part-name><score-instrument id="P1-I1"><instrument-name>Cello</instrument-name></score-instrument></score-part>
<score-part id="P2"><part-name>Piano</part-name><score-instrument id="P2-I1"><instrument-name>Piano</instrument-name><instrument-sound>keyboard.piano</instrument-sound></score-instrument>
<midi-instrument id="P2-I1"><midi-channel>2</midi-channel><midi-program>1</midi-program></midi-instrument></score-part></part-list>
<part id="P1"><measure number="1"><attributes><divisions>1</divisions></attributes><note><rest measure="yes"/><duration>4</duration><voice>1</voice></note></measure>
<measure number="2"><note><rest measure="yes"/><duration>4</duration><voice>1</voice></note></measure></part>
<part id="P2"><measure number="1">${FIRST}</measure><measure number="2">${SECOND}</measure></part></score-partwise>`;
  return new DOMParser().parseFromString(xml, "application/xml");
}

/** Where each measure of a part ends, following notes, backups and forwards. */
function lengths(part: Element): number[] {
  const child = (el: Element, tag: string) => Array.from(el.children).find((c) => c.localName === tag);
  return Array.from(part.children).filter((m) => m.localName === "measure").map((m) => {
    let at = 0;
    let end = 0;
    for (const el of Array.from(m.children)) {
      const d = Number(child(el, "duration")?.textContent ?? 0);
      if (el.localName === "backup") at -= d;
      else if (el.localName === "forward") at += d;
      else if (el.localName === "note" && !child(el, "chord")) at += d;
      end = Math.max(end, at);
    }
    return end;
  });
}

describe("split a part's two staves", () => {
  it("gives each staff a part of its own and asks which instruments they are", () => {
    const doc = score();
    expect(hasTwoStaves(doc, "P2")).toBe(true);
    expect(hasTwoStaves(doc, "P1")).toBe(false);
    expect(splitPart(doc, "P2")).toEqual(["P2", "P3"]);
    expect(staves(doc).map((s) => [s.part, s.name, s.staves, s.clef])).toEqual([
      ["P1", "Cello", 1, "G2"],
      ["P2", "Part 2", 1, "G2"],
      ["P3", "Part 3", 1, "F4"],
    ]);
    expect(unknownParts(doc).map((s) => s.part)).toEqual(["P2", "P3"]);
    const [, upper, lower] = Array.from(doc.querySelectorAll("score-partwise > part"));
    for (const p of [upper, lower]) {
      expect(p.querySelector("staff, staves")).toBeNull();
      expect(lengths(p)).toEqual([4, 4]);
      expect(p.querySelector("measure:last-of-type")!.lastElementChild!.localName).toBe("barline");
    }
    expect(Array.from(lower.querySelectorAll("measure:first-of-type pitch step")).map((s) => s.textContent)).toEqual(["C", "G", "D"]);
    expect(lower.querySelector("dynamics")).not.toBeNull();
    expect(upper.querySelector("dynamics")).toBeNull();
    expect(lower.querySelector("measure:last-of-type rest")?.getAttribute("measure")).toBe("yes");
    expect(doc.querySelector('score-part[id="P3"] score-instrument')?.getAttribute("id")).toBe("P3-I1");
  });

  it("takes the instruments it is given, and the result still reads as a score", () => {
    const doc = score();
    splitPart(doc, "P2", "Violin", "Cello");
    expect(staves(doc).map((s) => s.name)).toEqual(["Cello", "Violin", "Cello"]);
    expect(doc.querySelector('score-part[id="P3"] midi-program')?.textContent).toBe("43");
    const parsed = parseScore(serialize(doc));
    expect(parsed.parts.length).toBe(3);
  });

  it("refuses a one-staff part", () => {
    expect(() => splitPart(score(), "P1")).toThrow();
  });
});
