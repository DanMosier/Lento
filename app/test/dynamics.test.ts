import { describe, expect, it } from "vitest";
import { withPlayedOrder } from "./dynamics-helpers";
import { parseScore } from "../src/core/score";
import { analyze, DEFAULT_SETTINGS } from "../src/practice/analyze";
import { checkDynamics, overloaded, readDynamics, recordingNotes, type Dynamics } from "../src/practice/dynamics";
import { trackPitch } from "../src/practice/pitch";
import { takeReport } from "../src/practice/ai-prompt";
import { render, scoreXml } from "./synth";
import { suiteXml } from "../e2e/scores";

const mark = (m: string) => `<direction><direction-type><dynamics><${m}/></dynamics></direction-type></direction>`;
const wedge = (t: string) => `<direction><direction-type><wedge type="${t}"/></direction-type></direction>`;
const words = (t: string) => `<direction><direction-type><words>${t}</words></direction-type></direction>`;

/** The test etude (9 bars of 4) with directions put at the start of the cello part's measures, by number. */
function marked(at: Record<number, string>): string {
  const [head, cello] = scoreXml().split('<part id="P2">');
  return `${head}<part id="P2">${cello.replace(/<measure number="(\d+)">(\s*<attributes>.*?<\/attributes>)?/gs, (all, n) => all + (at[+n] ?? ""))}`;
}
const play = (xml: string, db: (beat: number) => number): Dynamics => {
  const score = parseScore(xml);
  return checkDynamics(analyze(score, trackPitch(render(score, { db })), DEFAULT_SETTINGS))!;
};

describe("reading dynamics", () => {
  it("finds marks, hairpins and written crescendos, in beats", () => {
    const d = readDynamics(parseScore(marked({ 1: mark("p"), 2: wedge("crescendo"), 4: wedge("stop") + mark("f"), 5: mark("sf"), 6: words("poco a poco dim."), 8: mark("fp") })));
    expect(d.marks.map((m) => [m.beat, m.text])).toEqual([[0, "p"], [12, "f"], [28, "fp"]]);
    expect(d.marks[2].level).toBe(d.marks[0].level); // fp leaves the music at p
    expect(d.hairpins).toEqual([{ from: 4, to: 12, up: true }, { from: 20, to: 28, up: false }]);
  });

  it("skips a written crescendo with no mark to end it", () => {
    expect(readDynamics(parseScore(marked({ 1: mark("p"), 6: words("cresc.") }))).hairpins).toEqual([]);
  });
});

describe("dynamics feedback", () => {
  const PF = marked({ 1: mark("p"), 5: mark("f") });

  it("hears a forte that came through, whatever the recording's own level", () => {
    const d = play(PF, (b) => (b < 16 ? -10 : 0));
    expect(d.headline).toBe("1 of 1 change in dynamics came through clearly.");
    expect(d.checks[0].text).toMatch(/^The f in measures 5–9 was (9|10|11) dB louder than the p before it \(measures 1–4\)/);
  });

  it("doesn't stretch an even take into dynamics", () => {
    const d = play(PF, () => 0);
    expect(d.checks.map((c) => c.ok)).toEqual([false]);
    expect(d.checks[0].text).toContain("about as loud as the p before it");
  });

  it("says when a forte was softer than the piano, or only a little louder", () => {
    expect(play(PF, (b) => (b < 16 ? 0 : -6)).checks[0].text).toMatch(/dB softer than the p before it .*, not louder/);
    const slight = play(PF, (b) => (b < 16 ? -3 : 0)).checks[0];
    expect([slight.ok, /only [23] dB louder/.test(slight.text)]).toEqual([false, true]);
  });

  it("isn't fooled by one loud knock or one weak note", () => {
    const d = play(PF, (b) => (b < 1 ? 6 : b < 16 ? -10 : b >= 20 && b < 21 ? -25 : 0));
    expect(d.checks[0].ok).toBe(true);
  });

  it("follows crescendos, flat ones and ones that went the other way", () => {
    const xml = marked({ 1: mark("p") + wedge("crescendo"), 5: wedge("stop") + mark("f") });
    const grew = play(xml, (b) => -12 + Math.min(12, (b / 16) * 12)).checks[0];
    expect(grew.ok).toBe(true);
    expect(grew.text).toMatch(/^The crescendo in measures 1–4 grew by \d+ dB/);
    expect(play(xml, () => 0).checks[0]).toMatchObject({ ok: false, text: expect.stringContaining("about the same level") });
    expect(play(xml, (b) => -Math.min(8, b / 2)).checks[0].text).toContain("got softer");
  });

  it("follows a diminuendo inside one long note", () => {
    const xml = marked({ 6: mark("f"), 7: wedge("diminuendo"), 8: wedge("stop") + mark("p") });
    const long = marked({ 6: wedge("diminuendo"), 8: wedge("stop") + mark("p") });
    expect(play(long, (b) => (b < 20 ? 0 : -Math.min(12, (b - 20) * 2))).checks[0].text).toContain("faded by");
    expect(play(xml, () => 0).checks.every((c) => !c.ok)).toBe(true); // too few beats sound under it to say it faded
  });

  it("says so when there is nothing to compare", () => {
    expect(play(scoreXml(), () => 0)).toMatchObject({ checks: [], headline: expect.stringContaining("no dynamics written") });
    expect(play(marked({ 1: mark("p") }), () => 0)).toMatchObject({ checks: [], headline: expect.stringContaining("No change in dynamics") });
  });

  it("explains missing crescendos in a converted score", () => {
    const xml = PF.replace("<part-list>", "<identification><encoding><software>homr</software></encoding></identification><part-list>");
    expect(play(xml, () => 0).notes.join()).toContain("converting a PDF doesn't read them yet");
    expect(play(PF, () => 0).notes).toEqual([]);
  });

  it("keeps the two times through a repeat apart", () => {
    const d = withPlayedOrder(marked({ 1: mark("p"), 3: mark("f") }), [0, 1, 2, 3, 0, 1, 2, 3], (b) => (b % 16 < 8 ? -10 : 0));
    expect(d.passages.map((p) => p.text)).toEqual(["p", "f", "p", "f"]);
    expect(d.checks.length).toBe(3);
    expect(d.checks.every((c) => c.ok)).toBe(true);
    expect(d.points.at(-1)!.beat).toBeGreaterThan(28);
  });

  it("names the movement, and doesn't carry a mark or a comparison over from the one before", () => {
    const f = '<direction><direction-type><dynamics><f/></dynamics></direction-type></direction>';
    const bars = suiteXml().replace(/<words>cresc\.<\/words>/g, "<words>dolce</words>").split("<measure ");
    bars[1] = bars[1].replace("<note>", `${mark("p")}<note>`); // Prélude 1
    bars[3] = bars[3].replace("<note>", `${f}<note>`); // Prélude 3
    bars[6] = bars[6].replace("<note>", `${mark("p")}<note>`); // Menuet II 3
    const d = play(bars.join("<measure "), (b) => (b < 8 ? -10 : 0));
    expect(d.checks.map((c) => c.text)).toEqual([expect.stringMatching(/^The f in Prélude m\. 3 was \d+ dB louder than the p before it \(Prélude m\. 1–2\)\.$/)]);
    expect(d.passages.map((p) => [p.text, p.fromMeasure, p.toMeasure])).toEqual([["p", 0, 1], ["f", 2, 2], ["p", 5, 6]]);
  });

  it("is in Claude's report, with what could be wrong with the recording", () => {
    const score = parseScore(PF);
    const a = analyze(score, trackPitch(render(score)), DEFAULT_SETTINGS);
    const r = takeReport(a, ["The microphone was overloaded."]);
    expect(r).toContain("Dynamics: 0 of 1 change");
    expect(r).toContain("Careful: The microphone was overloaded.");
  });
});

describe("the recording itself", () => {
  it("notices an overloaded microphone", () => {
    const wave = (gain: number) => Float32Array.from({ length: 22050 }, (_, i) => Math.max(-1, Math.min(1, gain * Math.sin(i / 20))));
    expect([overloaded(wave(0.9)), overloaded(wave(2))]).toEqual([false, true]);
  });
  it("says what could be wrong, and nothing otherwise", () => {
    expect(recordingNotes({ levelled: false, overloaded: false, playedAlong: false })).toEqual([]);
    expect(recordingNotes({ levelled: true, overloaded: true, playedAlong: true }).length).toBe(3);
  });
});
