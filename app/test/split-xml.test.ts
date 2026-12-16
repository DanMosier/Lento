import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { scoreText, parseScore } from "../src/core/score";
import { barRange, cutAdvice, makePiece, parseCuts, parseXml, rangesFor, readBars, suggestXmlCuts, type Bar } from "../src/split/xml";

const note = (step: string, oct: number, dur: number, extra = "", notations = "") =>
  `<note><pitch><step>${step}</step><octave>${oct}</octave></pitch><duration>${dur}</duration>${extra}<voice>1</voice><type>quarter</type>${notations ? `<notations>${notations}</notations>` : ""}</note>`;

/** Two parts, eight bars of 4/4 (divisions 1), two pieces: bars 1–4 end with a final bar line, bar 5 starts a piece in 3/4 with a new key. */
function book(): string {
  const cello = [
    `<measure number="1"><attributes><divisions>1</divisions><key><fifths>1</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef></attributes>
      <direction placement="above"><direction-type><words>Allegro</words></direction-type><sound tempo="120"/></direction>
      ${note("G", 3, 1, "", '<slur type="start" number="1"/>')}${note("A", 3, 1)}${note("B", 3, 1)}${note("C", 4, 1)}</measure>`,
    `<measure number="2">${note("D", 4, 4, '<tie type="start"/>', '<tied type="start"/>')}</measure>`,
    `<measure number="3">${note("D", 4, 4, '<tie type="stop"/>', '<tied type="stop"/><slur type="stop" number="1"/>')}</measure>`,
    `<measure number="4">${note("G", 3, 4)}<barline location="right"><bar-style>light-heavy</bar-style></barline></measure>`,
    `<measure number="5"><attributes><key><fifths>-1</fifths></key><time><beats>3</beats><beat-type>4</beat-type></time></attributes>
      <direction><direction-type><words>Minuet</words></direction-type><sound tempo="100"/></direction>${note("F", 3, 3)}</measure>`,
    `<measure number="6"><barline location="left"><repeat direction="forward"/></barline>${note("A", 3, 3, '<tie type="start"/>', '<tied type="start"/><slur type="start"/>')}
      <direction><direction-type><wedge type="crescendo"/></direction-type></direction></measure>`,
    `<measure number="7">${note("A", 3, 3, '<tie type="stop"/>', '<tied type="stop"/>')}<barline location="right"><repeat direction="backward"/></barline></measure>`,
    `<measure number="8"><attributes><clef><sign>C</sign><line>4</line></clef></attributes>${note("D", 4, 3, "", '<slur type="stop"/>')}
      <direction><direction-type><wedge type="stop"/></direction-type></direction><barline location="right"><bar-style>light-heavy</bar-style></barline></measure>`,
  ];
  const piano = Array.from({ length: 8 }, (_, i) =>
    `<measure number="${i + 1}">${i === 0 ? "<attributes><divisions>2</divisions><key><fifths>1</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves><clef number=\"1\"><sign>G</sign><line>2</line></clef><clef number=\"2\"><sign>F</sign><line>4</line></clef></attributes>" : ""}<note><rest measure="yes"/><duration>${i < 4 ? 8 : 6}</duration><voice>1</voice><staff>1</staff></note></measure>`,
  );
  return `<?xml version="1.0"?><score-partwise version="4.0"><work><work-title>Book of Pieces</work-title></work><movement-title>Book</movement-title>
    <identification><creator type="composer">Anon</creator></identification>
    <credit page="1"><credit-words>Book of Pieces</credit-words></credit>
    <part-list><score-part id="P1"><part-name>Cello</part-name></score-part><score-part id="P2"><part-name>Piano</part-name></score-part></part-list>
    <part id="P1">${cello.join("")}</part><part id="P2">${piano.join("")}</part></score-partwise>`;
}

const q = (doc: Document, sel: string) => Array.from(doc.querySelectorAll(sel));

describe("reading the bars of a book", () => {
  const bars = readBars(parseXml(book()));

  it("finds final bar lines, key, time and tempo changes", () => {
    expect(bars).toHaveLength(8);
    expect(bars[3].finalBar).toBe(true);
    expect(bars[4]).toMatchObject({ keyChange: true, timeChange: true, tempo: 100, words: "Minuet" });
    expect(bars[5].repeatStart).toBe(true);
    expect(bars[6].repeatEnd).toBe(true);
  });

  it("suggests a new piece after a final bar line, with the words over it as a title", () => {
    expect(suggestXmlCuts(bars)).toEqual([{ at: 4, why: "final bar line before it", title: "Minuet" }]);
  });

  it("suggests where bar numbers start again from 1", () => {
    const b: Bar[] = ["1", "2", "3", "1", "2", "3"].map((number, index) => ({ ...bars[0], index, number, finalBar: false, keyChange: false, timeChange: false, tempo: undefined, words: undefined }));
    expect(suggestXmlCuts(b).map((c) => c.at)).toEqual([3]);
    // printed numbers repeat, so bars are counted from the start of the file
    expect(parseCuts("4", b).cuts).toEqual([3]);
  });

  it("reads typed bars by their printed numbers", () => {
    expect(parseCuts("5, 7 bar3 99 1", bars)).toEqual({ cuts: [2, 4, 6], unknown: ["99"] });
    expect(rangesFor([4], 8)).toEqual([{ from: 0, to: 4 }, { from: 4, to: 8 }]);
    expect(barRange(bars, 4, 8)).toBe("bars 5–8");
  });

  it("warns about a cut inside a repeat", () => {
    expect(cutAdvice(bars, 6)).toMatch(/inside the repeat of bars 6–7/);
    expect(cutAdvice(bars, 4)).toBeNull();
  });
});

describe("making a piece from a range of bars", () => {
  const doc = parseXml(book());

  it("carries key, time, clefs, divisions and tempo into a piece that starts mid-book", () => {
    const made = makePiece(doc, { from: 2, to: 4, title: "Second half" }, "Anon");
    const out = parseXml(made.xml);
    const [p1, p2] = q(out, "part");
    const a1 = p1.querySelector("measure attributes")!;
    expect(a1.querySelector("divisions")?.textContent).toBe("1");
    expect(a1.querySelector("key fifths")?.textContent).toBe("1");
    expect(a1.querySelector("time beats")?.textContent).toBe("4");
    expect(a1.querySelector("clef sign")?.textContent).toBe("F");
    expect(Array.from(a1.children).map((c) => c.localName)).toEqual(["divisions", "key", "time", "clef"]);
    const a2 = p2.querySelector("measure attributes")!;
    expect(a2.querySelector("divisions")?.textContent).toBe("2");
    expect(a2.querySelector("staves")?.textContent).toBe("2");
    expect(q(out, "part:nth-of-type(2) measure:first-child clef").length).toBe(2);
    // the tempo in force, with its words
    const dir = p1.querySelector("measure direction")!;
    expect(dir.querySelector("sound")?.getAttribute("tempo")).toBe("120");
    expect(dir.querySelector("words")?.textContent).toBe("Allegro");
    // renumbered, titled, no book credits
    expect(q(out, "part:first-of-type measure").map((m) => m.getAttribute("number"))).toEqual(["1", "2"]);
    expect(out.querySelector("work-title")?.textContent).toBe("Second half");
    expect(out.querySelector("movement-title")).toBeNull();
    expect(out.querySelector("credit")).toBeNull();
    // it plays: the piece reads as two bars of D then G at 120
    const s = parseScore(made.xml);
    expect(s.notes.map((n) => n.name)).toEqual(["D4", "G3"]);
    expect(s.tempos[0][1]).toBe(120);
    expect(s.timeSignature).toEqual([4, 4]);
  });

  it("closes a tie and a slur cut off at the start of the piece", () => {
    const out = parseXml(makePiece(doc, { from: 2, to: 4, title: "x" }).xml);
    expect(out.querySelector("tie")).toBeNull();
    expect(out.querySelector("tied")).toBeNull();
    expect(out.querySelector("slur")).toBeNull();
  });

  it("closes ties, slurs and hairpins cut off at the end of the piece", () => {
    const made = makePiece(doc, { from: 0, to: 2, title: "x" });
    const out = parseXml(made.xml);
    expect(out.querySelector("tie")).toBeNull();
    expect(out.querySelector("tied")).toBeNull();
    // the slur from bar 1 stops on the last note before the cut
    const stops = q(out, 'slur[type="stop"]');
    expect(stops).toHaveLength(1);
    expect(stops[0].closest("measure")?.getAttribute("number")).toBe("2");
    const second = makePiece(doc, { from: 4, to: 6, title: "y" });
    const o2 = parseXml(second.xml);
    expect(q(o2, 'wedge[type="stop"]')).toHaveLength(1);
    // a slur that starts on the piece's last note has nowhere to go: taken out
    expect(o2.querySelector("slur")).toBeNull();
    // the repeat's end is in the next piece: its start sign is taken out, and said so
    expect(o2.querySelector("repeat")).toBeNull();
    expect(second.warnings.join(" ")).toMatch(/repeat/);
  });

  it("keeps a whole piece as it was, apart from the numbers and title", () => {
    const made = makePiece(doc, { from: 4, to: 8, title: "Minuet" });
    const out = parseXml(made.xml);
    expect(q(out, 'tie[type="start"]')).toHaveLength(1);
    expect(q(out, 'tie[type="stop"]')).toHaveLength(1);
    expect(q(out, "repeat")).toHaveLength(2);
    expect(q(out, "wedge")).toHaveLength(2);
    expect(made.warnings).toEqual([]);
    const s = parseScore(made.xml);
    expect(s.timeSignature).toEqual([3, 4]);
    expect(s.tempos[0][1]).toBe(100);
  });

  it("splits a real score into pieces that together hold every note", () => {
    const xml = scoreText("x.mxl", new Uint8Array(readFileSync("public/examples/bach-prelude-1007.mxl")).buffer as ArrayBuffer);
    const whole = parseScore(xml);
    const d = parseXml(xml);
    const bars = readBars(d);
    const ranges = rangesFor([10, 25], bars.length);
    const pieces = ranges.map((r, i) => parseScore(makePiece(d, { ...r, title: `P${i}` }).xml));
    expect(pieces.reduce((n, p) => n + p.notes.length, 0)).toBe(whole.notes.length);
    expect(pieces.flatMap((p) => p.notes.map((n) => n.midi))).toEqual(whole.notes.map((n) => n.midi));
  });
});
