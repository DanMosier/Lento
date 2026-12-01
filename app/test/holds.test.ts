import { describe, expect, it } from "vitest";
import { parseScore, type Score } from "../src/core/score";
import { analyze, DEFAULT_SETTINGS } from "../src/practice/analyze";
import { trackPitch } from "../src/practice/pitch";
import { render, scoreXml } from "./synth";
import { cleanHolds, DEFAULT_HOLDS, fermataLabel, NO_HOLDS, pauseLabel } from "../src/core/holds";

/** Quarter notes at 60 bpm (one second each), with marks on some of them. */
function xml(cello: string[], piano: string[] = [], tempos = ""): string {
  const note = (mark: string, step = "C") =>
    `<note><pitch><step>${step}</step><octave>3</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type>${
      mark === "f" ? "<notations><fermata/></notations>" : mark === "c" ? "<notations><articulations><caesura/></articulations></notations>" : mark === "b" ? "<notations><articulations><breath-mark/></articulations></notations>" : ""
    }</note>`;
  const part = (id: string, marks: string[], extra = "") =>
    `<part id="${id}"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>` +
    `<direction><sound tempo="60"/></direction>${extra}${marks.map((m) => note(m)).join("")}</measure></part>`;
  const parts = [["P1", "Cello", cello], ...(piano.length ? [["P2", "Piano", piano]] : [])] as [string, string, string[]][];
  return (
    `<?xml version="1.0"?><score-partwise><part-list>${parts.map(([id, name]) => `<score-part id="${id}"><part-name>${name}</part-name></score-part>`).join("")}</part-list>` +
    parts.map(([id, , m], i) => part(id, m, i === 0 ? tempos : "")).join("") +
    `</score-partwise>`
  );
}

const starts = (s: ReturnType<typeof parseScore>) => s.notes.map((n) => +n.startSec.toFixed(3));
const lengths = (s: ReturnType<typeof parseScore>) => s.notes.map((n) => +n.durationSec.toFixed(3));

describe("fermatas and caesuras", () => {
  it("plays them as written unless asked", () => {
    const s = parseScore(xml(["", "f", "c", ""]));
    expect(starts(s)).toEqual([0, 1, 2, 3]);
    expect(s.holdMarks.fermatas).toEqual([[1, 2]]);
    expect(s.holdMarks.pauses).toEqual([{ beat: 3, breath: false }]);
  });

  it("holds a fermata and leaves silence after a caesura", () => {
    const s = parseScore(xml(["", "f", "c", ""]), undefined, undefined, DEFAULT_HOLDS);
    expect(starts(s)).toEqual([0, 1, 3, 5]); // fermata 2 s instead of 1, then a 1-beat pause after the caesura note
    expect(lengths(s)).toEqual([1, 2, 1, 1]); // the caesura note doesn't sound through its pause
    expect(s.secondsAt(1.5)).toBeCloseTo(2, 6); // halfway through the fermata
    expect(s.heldBeat(4)).toBeCloseTo(6, 3); // 4 written beats take 6 as played
    expect(s.soundEndAt(3)).toBeCloseTo(4, 6);
    expect(s.secondsAt(3)).toBeCloseTo(5, 6);
  });

  it("never jumps in time, so the cursor can follow", () => {
    const s = parseScore(xml(["", "f", "c", ""]), undefined, undefined, DEFAULT_HOLDS);
    let last = 0;
    for (let b = 0; b <= 4; b += 1 / 4096) {
      const t = s.secondsAt(b);
      expect(t).toBeGreaterThanOrEqual(last);
      expect(t - last).toBeLessThan(0.3); // a pause is spread over a sliver of beat (1/1024), not a gap
      last = t;
    }
  });

  it("changes with the setting, without reading the score again", () => {
    const s = parseScore(xml(["", "f", "b", ""]), undefined, undefined, DEFAULT_HOLDS);
    expect(starts(s)).toEqual([0, 1, 3, 4.5]); // a breath mark pauses half as long
    s.setHolds({ fermata: 3, caesura: 2 });
    expect(starts(s)).toEqual([0, 1, 4, 6]);
    s.setHolds(NO_HOLDS);
    expect(starts(s)).toEqual([0, 1, 2, 3]);
  });

  it("keeps all parts together when only one part has the fermata", () => {
    const text = xml(["", "", "", ""], ["", "f", "", ""]);
    const cello = parseScore(text, "P1", undefined, DEFAULT_HOLDS);
    const piano = parseScore(text, "P2", undefined, DEFAULT_HOLDS);
    expect(starts(cello)).toEqual([0, 1, 3, 4]);
    expect(starts(piano)).toEqual(starts(cello));
  });

  it("plays a fermata as written when the file slows down for it itself", () => {
    const slow = `<direction><sound tempo="60"/></direction>`;
    // tempo 30 at beat 1 and back to 60 at beat 2: the file already holds it
    const text = xml(["", "f", "", ""]).replace(
      /(<note>.*?<\/note>)(<note>.*?<\/note>)(<note>)/,
      `$1<direction><sound tempo="30"/></direction>$2${slow}$3`,
    );
    const s = parseScore(text, undefined, undefined, DEFAULT_HOLDS);
    expect(starts(s)).toEqual([0, 1, 3, 4]); // 2 s from the file's own slower tempo, not 4
  });

  it("holds a fermata over the final barline", () => {
    const text = xml(["", "", "", ""]).replace("</measure>", `<barline location="right"><fermata/></barline></measure>`);
    const s = parseScore(text, undefined, undefined, DEFAULT_HOLDS);
    expect(lengths(s)).toEqual([1, 1, 1, 2]);
  });

  it("keeps settings in range", () => {
    expect(cleanHolds({ fermata: 9, caesura: -1 })).toEqual({ fermata: 4, caesura: 0 });
    expect(cleanHolds(null)).toEqual(DEFAULT_HOLDS);
    expect(fermataLabel(1)).toBe("not held");
    expect(fermataLabel(2)).toBe("held 2× as long");
    expect(pauseLabel(0.5)).toBe("a pause of half a beat");
    expect(pauseLabel(1)).toBe("a pause of 1 beat");
  });
});

describe("checking a recording with a held fermata", () => {
  // the etude with a fermata on the half note that opens measure 3 and a caesura after measure 5's last note
  const etude = scoreXml()
    .replace(/(<measure number="3">\s*<note><pitch><step>D<\/step><octave>4<\/octave><\/pitch><duration>4<\/duration>)/, "$1<notations><fermata/></notations>")
    .replace(/(<measure number="5">(?:\s*<note>.*?<\/note>){3}\s*<note><pitch><step>A<\/step><octave>3<\/octave><\/pitch><duration>2<\/duration>)/s, "$1<notations><articulations><caesura/></articulations></notations>");
  /** A take played the way playback plays it: fermata held, pause taken. */
  const heldTake = (s: Score) => {
    const asPlayed = s.notes.map((n) => ({ ...n, beat: s.heldBeat(n.beat), duration: s.heldBeat(n.beat + n.duration) - s.heldBeat(n.beat) }));
    // keep the pause silent: the caesura note ends where it's written
    for (const [i, n] of s.notes.entries()) if (s.holdMarks.pauses.some((p) => Math.abs(p.beat - n.beat - n.duration) < 1e-6)) asPlayed[i].duration = n.duration;
    return render({ ...s, notes: asPlayed });
  };

  it("finds the marks in the test etude", () => {
    const s = parseScore(etude, undefined, undefined, DEFAULT_HOLDS);
    expect(s.holdMarks.fermatas).toEqual([[8, 10]]);
    expect(s.holdMarks.pauses).toEqual([{ beat: 20, breath: false }]);
  });

  it("doesn't call the notes after a held fermata late", () => {
    const s = parseScore(etude, undefined, undefined, DEFAULT_HOLDS);
    const a = analyze(s, trackPitch(heldTake(s), DEFAULT_SETTINGS.a4), DEFAULT_SETTINGS);
    expect(a.results.filter((r) => r.timing).map((r) => [r.index, r.timingMs])).toEqual([]);
    expect(a.results.filter((r) => r.status === "missed")).toEqual([]);
  });

  it("would, if the score were read without holds", () => {
    const held = parseScore(etude, undefined, undefined, DEFAULT_HOLDS);
    const plain = parseScore(etude);
    const a = analyze(plain, trackPitch(heldTake(held), DEFAULT_SETTINGS.a4), DEFAULT_SETTINGS);
    expect(a.results.filter((r) => r.timing === "late").length).toBeGreaterThan(0);
  });
});
