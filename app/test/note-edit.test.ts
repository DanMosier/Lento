import { describe, expect, it } from "vitest";
import { addBar, addNote, alterNote, deleteBar, deleteNote, dotNote, moveNote, type NewNote, noteInfo, setNoteLength, toggleRest } from "../src/convert/note-edit";
import { scoreNotes } from "../src/core/pdf-follow/score-notes";

type Extra = { acc?: string; alter?: number; type?: string; dur?: number; beam?: string; tie?: string; marks?: string; chord?: boolean; voice?: number; dot?: boolean; triplet?: boolean };
/** n("F4", { ... }): an eighth in divisions of 2 unless told otherwise. "r" is a rest. */
function n(name: string, x: Extra = {}): string {
  const pitch = name === "r" ? "<rest/>" : `<pitch><step>${name[0]}</step>${x.alter ? `<alter>${x.alter}</alter>` : ""}<octave>${name[1]}</octave></pitch>`;
  const tied = x.tie ? `<tied type="${x.tie}"/>` : "";
  return `<note>${x.chord ? "<chord/>" : ""}${pitch}<duration>${x.dur ?? 1}</duration>${x.tie ? `<tie type="${x.tie}"/>` : ""}<voice>${x.voice ?? 1}</voice><type>${x.type ?? "eighth"}</type>${x.dot ? "<dot/>" : ""}${x.acc ? `<accidental>${x.acc}</accidental>` : ""}${x.triplet ? "<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>" : ""}${x.beam ? `<beam number="1">${x.beam}</beam>` : ""}${tied || x.marks ? `<notations>${tied}${x.marks ?? ""}</notations>` : ""}</note>`;
}
const slur = (type: string) => `<slur type="${type}" number="1"/>`;
const quarter = { dur: 2, type: "quarter" };

function score(...bars: string[]): Document {
  const first = "<attributes><divisions>2</divisions><key><fifths>1</fifths></key><time><beats>2</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef></attributes>";
  return new DOMParser().parseFromString(`<score-partwise><part-list><score-part id="P1"><part-name>Cello</part-name></score-part></part-list><part id="P1">${bars.map((b, i) => `<measure number="${i + 1}">${i ? "" : first}${b}</measure>`).join("")}</part></score-partwise>`, "application/xml");
}
const notes = (d: Document) => Array.from(d.getElementsByTagName("note"));
const get = (e: Element, tag: string) => e.getElementsByTagName(tag)[0]?.textContent ?? "";
const names = (d: Document) => notes(d).map((e) => (e.getElementsByTagName("rest").length ? "r" : `${get(e, "step")}${({ "1": "#", "-1": "b" } as Record<string, string>)[get(e, "alter")] ?? ""}${get(e, "octave")}`));
const all = (d: Document, tag: string) => notes(d).map((e) => get(e, tag));
const order = ["chord", "pitch", "rest", "duration", "tie", "voice", "type", "dot", "accidental", "time-modification", "stem", "staff", "beam", "notations"];
/** Every note's parts are in the order MusicXML wants. */
const inOrder = (d: Document) => notes(d).every((e) => Array.from(e.children).every((c, i, l) => !i || order.indexOf(l[i - 1].localName) <= order.indexOf(c.localName)));

describe("editing a note's pitch", () => {
  it("takes the key's sharp on the line it lands on", () => {
    const d = score(n("E3") + n("G3") + n("D3", quarter));
    expect(moveNote(d, 0, 1)).toBe("Measure 1: E3 is now F♯3");
    moveNote(d, 1, -7);
    expect(names(d)).toEqual(["F#3", "G2", "D3"]);
  });

  it("keeps a sign printed before the note, and later notes in the bar follow it", () => {
    const d = score(n("D3", { acc: "sharp", alter: 1 }) + n("D3", { alter: 1 }) + n("C3") + n("E3"));
    moveNote(d, 0, -1); // the sharp was before a C
    expect(names(d)).toEqual(["C#3", "D3", "C#3", "E3"]);
  });

  it("puts a sign only where one is needed", () => {
    const d = score(n("F3", { alter: 1 }) + n("F3", { alter: 1 }) + n("C3") + n("D3"));
    alterNote(d, 0, 0);
    expect(names(d)).toEqual(["F3", "F3", "C3", "D3"]);
    expect(all(d, "accidental")).toEqual(["natural", "", "", ""]);
    alterNote(d, 0, 1); // as in the key
    expect(names(d)).toEqual(["F#3", "F#3", "C3", "D3"]);
    expect(all(d, "accidental")).toEqual(["", "", "", ""]);
    alterNote(d, 2, 1);
    expect(all(d, "accidental")).toEqual(["", "", "sharp", ""]);
    expect(inOrder(d)).toBe(true);
  });

  it("moves notes tied together as one, over the barline too", () => {
    const d = score(n("C3", quarter) + n("C3", { ...quarter, tie: "start", acc: "sharp", alter: 1 }), n("C3", { ...quarter, tie: "stop", alter: 1 }) + n("C3", quarter));
    moveNote(d, 2, 1);
    expect(names(d)).toEqual(["C3", "D#3", "D#3", "C3"]);
    alterNote(d, 1, 0);
    expect(names(d)).toEqual(["C3", "D3", "D3", "C3"]);
    expect(all(d, "accidental")).toEqual(["", "", "", ""]);
  });

  it("refuses to move a rest", () => {
    expect(() => moveNote(score(n("r") + n("C3")), 0, 1)).toThrow(/rest/);
  });
});

describe("editing a note's length", () => {
  it("changes the whole chord, says how full the bar is, and beams what is left", () => {
    const d = score(n("C3", { beam: "begin" }) + n("E3", { chord: true }) + n("D3", { beam: "continue" }) + n("E3", { beam: "continue" }) + n("G3", { beam: "end" }));
    expect(noteInfo(d, 0).beats).toEqual({ has: 2, wants: 2 });
    expect(setNoteLength(d, 1, "quarter")).toBe("Measure 1: E3 from eighth to quarter");
    expect(all(d, "duration")).toEqual(["2", "2", "1", "1", "1"]);
    expect(all(d, "beam")).toEqual(["", "", "begin", "continue", "end"]);
    expect(noteInfo(d, 0).beats).toEqual({ has: 2.5, wants: 2 });
    setNoteLength(d, 0, "eighth"); // back: joined to the short notes of its own beat only when those have no beam
    expect(all(d, "duration")).toEqual(["1", "1", "1", "1", "1"]);
  });

  it("makes the part's durations finer when it has to", () => {
    const d = score(n("C3") + n("D3") + n("E3", quarter), n("C3", { dur: 4, type: "half" }));
    setNoteLength(d, 1, "32nd");
    expect(get(d.documentElement, "divisions")).toBe("8");
    expect(all(d, "duration")).toEqual(["4", "1", "8", "16"]);
    dotNote(d, 0);
    expect(all(d, "duration")).toEqual(["6", "1", "8", "16"]);
    expect(noteInfo(d, 0)).toMatchObject({ dotted: true, title: "Measure 1 · C3 · dotted eighth" });
    expect(inOrder(d)).toBe(true);
  });

  it("keeps a triplet a triplet", () => {
    const d = score(n("C3", { triplet: true }) + n("D3", { triplet: true }) + n("E3", { triplet: true }));
    setNoteLength(d, 0, "quarter");
    expect(Number(all(d, "duration")[0]) / Number(get(d.documentElement, "divisions"))).toBeCloseTo(2 / 3);
  });

  it("leaves the bar's other voice where it was", async () => {
    const d = score(n("C3", quarter) + n("D3", quarter) + "<backup><duration>4</duration></backup>" + n("G2", { voice: 2, dur: 4, type: "half" }));
    setNoteLength(d, 0, "eighth");
    expect(get(d.getElementsByTagName("backup")[0], "duration")).toBe("3");
    setNoteLength(d, 1, "eighth");
    deleteNote(d, 0);
    deleteNote(d, 0);
    expect(d.getElementsByTagName("backup")).toHaveLength(0);
    expect((await scoreNotes(d)).bars[0]).toHaveLength(1);
  });
});

describe("rests, and taking notes out", () => {
  it("makes a note a rest and back", () => {
    const d = score(n("C3", { acc: "sharp", alter: 1, beam: "begin" }) + n("C3", { alter: 1, beam: "continue" }) + n("E3", { beam: "continue" }) + n("G3", { beam: "end" }));
    expect(toggleRest(d, 0)).toBe("Measure 1: C♯3 is now an eighth rest");
    expect(names(d)).toEqual(["r", "C3", "E3", "G3"]);
    expect(all(d, "beam")).toEqual(["", "begin", "continue", "end"]);
    expect(noteInfo(d, 0)).toMatchObject({ rest: true, type: "eighth" });
    toggleRest(d, 0);
    expect(names(d)).toEqual(["C3", "C3", "E3", "G3"]);
    expect(inOrder(d)).toBe(true);
  });

  it("takes a note out without a gap, and hands its slur on", () => {
    const d = score(n("C3", { marks: slur("start") }) + n("D3") + n("E3", { marks: slur("stop") }) + n("G3"));
    deleteNote(d, 0);
    expect(names(d)).toEqual(["D3", "E3", "G3"]);
    expect(notes(d).map((e) => e.getElementsByTagName("slur")[0]?.getAttribute("type") ?? "")).toEqual(["start", "stop", ""]);
    deleteNote(d, 0); // now nothing is left to slur
    expect(d.getElementsByTagName("slur")).toHaveLength(0);
    expect(d.getElementsByTagName("notations")).toHaveLength(0);
  });

  it("takes one note out of a chord, also the first", () => {
    const d = score(n("C3", { ...quarter, marks: slur("start") }) + n("E3", { ...quarter, chord: true }) + n("G3", { ...quarter, marks: slur("stop") }));
    deleteNote(d, 0);
    expect(names(d)).toEqual(["E3", "G3"]);
    expect(d.getElementsByTagName("chord")).toHaveLength(0);
    expect(d.getElementsByTagName("slur")).toHaveLength(2);
    expect(inOrder(d)).toBe(true);
  });

  it("takes ties off with the note", () => {
    const d = score(n("C3", quarter) + n("C3", { ...quarter, tie: "start" }), n("C3", { ...quarter, tie: "stop" }) + n("D3", quarter));
    deleteNote(d, 1);
    expect(d.getElementsByTagName("tie").length + d.getElementsByTagName("tied").length).toBe(0);
  });

  it("leaves a whole-bar rest for the last note, which can be a note again", () => {
    const d = score(n("C3", { triplet: true }), n("D3", quarter));
    deleteNote(d, 0);
    expect(names(d)).toEqual(["r", "D3"]);
    expect(d.getElementsByTagName("rest")[0].getAttribute("measure")).toBe("yes");
    expect(noteInfo(d, 0).beats).toEqual({ has: 2, wants: 2 });
    expect(() => deleteNote(d, 0)).toThrow(/all there is/);
    toggleRest(d, 0);
    expect(noteInfo(d, 0).title).toBe("Measure 1 · D3 · half");
    expect(d.getElementsByTagName("rest")).toHaveLength(0);
  });
});

it("the overlay names notes by their place in the file", async () => {
  const d = score(n("C3") + n("E3", { chord: true }) + n("r") + n("D3", quarter), n("G3", quarter));
  const { bars } = await scoreNotes(d);
  expect(bars.map((b) => b.map((o) => [...o.heads, ...o.rests].map((h) => h.note)))).toEqual([[[0, 1], [2], [3]], [[4]]]);
});

describe("adding notes", () => {
  // where the notes are drawn: evenly, 10 apart, a staff's line gap being 1
  const at = (x: number, step: number, more: Partial<NewNote> = {}): NewNote => ({ bar: 0, staff: 0, step, hollow: false, x, gap: 1, xOf: (i) => ({ x: i * 10, onPage: true }), after: null, ...more });

  it("puts a note between its neighbors, as high as it is printed, and under their beam", () => {
    const d = score(n("C3", { beam: "begin" }) + n("E3", { beam: "end" }) + n("G3", quarter));
    expect(addNote(d, at(5, 6))).toEqual({ said: "Measure 1: F♯3 added", note: 1 }); // the key's sharp
    expect(names(d)).toEqual(["C3", "F#3", "E3", "G3"]);
    expect(all(d, "type")).toEqual(["eighth", "eighth", "eighth", "quarter"]);
    expect(all(d, "beam")).toEqual(["begin", "continue", "end", ""]);
    expect(noteInfo(d, 1).beats).toEqual({ has: 2.5, wants: 2 });
    expect(inOrder(d)).toBe(true);
  });

  it("before the first and after the last, a half where the head is hollow", () => {
    const d = score(n("C3", quarter));
    expect(addNote(d, at(-5, 0)).note).toBe(0);
    expect(addNote(d, at(99, 1, { hollow: true })).note).toBe(2);
    expect(names(d)).toEqual(["G2", "C3", "A2"]);
    expect(all(d, "duration")).toEqual(["2", "2", "4"]);
  });

  it("into a chord, once", () => {
    const d = score(n("C3", quarter) + n("D3", quarter));
    expect(addNote(d, at(0.3, 5)).said).toBe("Measure 1: E3 added to the chord");
    expect(names(d)).toEqual(["C3", "E3", "D3"]);
    expect(noteInfo(d, 1).beats).toEqual({ has: 2, wants: 2 });
    expect(() => addNote(d, at(0, 5))).toThrow(/already/);
    expect(inOrder(d)).toBe(true);
  });

  it("not into the chord of a note that is only guessed to be there", () => {
    const d = score(n("C3", quarter) + n("D3", quarter));
    addNote(d, at(10.3, 5, { xOf: (i) => ({ x: i * 10, onPage: i === 0 }) }));
    expect(names(d)).toEqual(["C3", "D3", "E3"]);
    expect(d.getElementsByTagName("chord")).toHaveLength(0);
  });

  it("in place of a rest printed there, or of a whole-bar rest", () => {
    const d = score(n("C3") + n("r") + n("D3", quarter), '<note><rest measure="yes"/><duration>4</duration><voice>1</voice></note>');
    expect(addNote(d, at(10, 5)).said).toBe("Measure 1: E3 added in place of the rest");
    addNote(d, at(33, 0, { bar: 1 }));
    expect(names(d)).toEqual(["C3", "E3", "D3", "G2"]);
    expect(all(d, "type")).toEqual(["eighth", "eighth", "quarter", "quarter"]);
  });

  it("after the chosen note where the bar's notes aren't drawn", () => {
    const d = score(n("C3") + n("D3") + n("E3", quarter));
    expect(addNote(d, at(500, 2, { xOf: () => null, after: 0 })).note).toBe(1);
    expect(names(d)).toEqual(["C3", "B2", "D3", "E3"]);
  });

  it("on the right staff of the right part, leaving the other voice alone", () => {
    const d = duo();
    expect(addNote(d, at(99, 0, { staff: 2, bar: 0 })).said).toBe("Measure 1: G2 added");
    const added = notes(d).find((e) => names(d)[notes(d).indexOf(e)] === "G2")!;
    expect(get(added, "staff")).toBe("2");
    expect(added.parentElement!.parentElement!.id).toBe("P2");
    expect(() => addNote(d, at(0, 0, { staff: 3 }))).toThrow(/no part/);
  });
});

/** A one-staff part and a piano, two bars. */
function duo(): Document {
  const time = "<time><beats>2</beats><beat-type>4</beat-type></time>";
  const on = (s: string, staff: number) => s.replace("</note>", `<staff>${staff}</staff></note>`).replace(/(<staff>\d<\/staff>)/, "$1");
  const half = { dur: 4, type: "half" };
  const piano = on(n("C5", half), 1) + "<backup><duration>4</duration></backup>" + on(n("C3", { ...half, voice: 5 }), 2);
  return new DOMParser().parseFromString(
    `<score-partwise><part-list><score-part id="P1"/><score-part id="P2"/></part-list><part id="P1"><measure number="1"><attributes><divisions>2</divisions>${time}<clef><sign>F</sign><line>4</line></clef></attributes>${n("C3", half)}</measure><measure number="2">${n("D3", half)}</measure></part><part id="P2"><measure number="1"><attributes><divisions>2</divisions>${time}<staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>${piano}</measure><measure number="2">${piano}</measure></part></score-partwise>`,
    "application/xml",
  );
}

describe("adding and deleting bars", () => {
  const numbers = (d: Document, part = 0) => Array.from(d.getElementsByTagName("part")[part].children).map((m) => m.getAttribute("number"));

  it("adds an empty bar to every part and staff, and numbers the rest again", () => {
    const d = duo();
    expect(addBar(d, 0, "after")).toEqual({ said: "Empty measure 2 added", note: 1 });
    expect([numbers(d), numbers(d, 1)]).toEqual([["1", "2", "3"], ["1", "2", "3"]]);
    expect(names(d)).toEqual(["C3", "r", "D3", "C5", "C3", "r", "r", "C5", "C3"]);
    expect(noteInfo(d, 1).beats).toEqual({ has: 2, wants: 2 });
    expect(noteInfo(d, 6).beats).toEqual({ has: 2, wants: 2 });
  });

  it("before the first bar, the new one takes the clef, key and time", () => {
    const d = score(n("C3", quarter) + n("D3", quarter), n("E3", quarter));
    addBar(d, 0, "before");
    expect(numbers(d)).toEqual(["1", "2", "3"]);
    const [first, second] = Array.from(d.getElementsByTagName("measure"));
    expect([first, second].map((m) => m.getElementsByTagName("attributes").length)).toEqual([1, 0]);
    expect(first.firstElementChild!.localName).toBe("attributes");
    expect(noteInfo(d, 1).beats).toEqual({ has: 2, wants: 2 });
  });

  it("keeps the double line at the end, and stops numbering where the next piece starts", () => {
    const end = '<barline location="right"><bar-style>light-heavy</bar-style></barline>';
    const d = score(n("C3"), n("D3"), n("E3") + end);
    d.getElementsByTagName("measure")[2].setAttribute("number", "1");
    addBar(d, 0, "after");
    expect(numbers(d)).toEqual(["1", "2", "3", "1"]);
    addBar(d, 3, "after");
    expect(d.getElementsByTagName("measure")[4].lastElementChild!.localName).toBe("barline");
    expect(d.getElementsByTagName("barline")).toHaveLength(1);
  });

  it("deletes a bar in every part", () => {
    const d = duo();
    expect(deleteBar(d, 0)).toEqual({ said: "Measure 1 taken out", note: 0 });
    expect([numbers(d), numbers(d, 1)]).toEqual([["1"], ["1"]]);
    expect(names(d)).toEqual(["D3", "C5", "C3"]);
    expect(noteInfo(d, 0).beats).toEqual({ has: 2, wants: 2 }); // the divisions and time stay
    expect(addNote(d, { bar: 0, staff: 0, step: 0, hollow: false, x: 9, gap: 1, xOf: () => ({ x: 0, onPage: true }), after: null }).said).toContain("G2"); // and the clef
    expect(() => deleteBar(d, 0)).toThrow(/only bar/);
  });

  it("hands slurs, ties, hairpins and tempo on when a bar goes", () => {
    const wedge = (type: string) => `<direction><direction-type><wedge type="${type}"/></direction-type></direction>`;
    const tempo = '<direction><direction-type><words>Allegro</words></direction-type><sound tempo="120"/></direction>';
    const d = score(n("C3", { ...quarter, marks: slur("start") }) + n("D3", { ...quarter, tie: "start" }), tempo + n("D3", { ...quarter, tie: "stop" }) + wedge("crescendo") + n("E3", { ...quarter, marks: slur("stop") }), n("F3", quarter) + wedge("stop"));
    deleteBar(d, 2);
    expect(names(d)).toEqual(["C3", "D3", "F3"]);
    expect(notes(d).map((e) => e.getElementsByTagName("slur")[0]?.getAttribute("type") ?? "")).toEqual(["start", "stop", ""]);
    expect(d.getElementsByTagName("tie")).toHaveLength(0);
    expect(Array.from(d.getElementsByTagName("wedge")).map((w) => w.getAttribute("type"))).toEqual(["crescendo", "stop"]);
    expect(d.getElementsByTagName("sound")[0].getAttribute("tempo")).toBe("120");
  });
});
