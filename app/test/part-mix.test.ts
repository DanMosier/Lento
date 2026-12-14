import { describe, expect, it } from "vitest";
import { MidiVoice } from "../src/core/midi-voice";
import { choiceLabel, cleanChoice, heard, heardOthers, partGain, sameLayout, type PartChoice } from "../src/practice/parts";

const parts = [
  { id: "P1", name: "Violin" },
  { id: "P2", name: "Cello" },
  { id: "P3", name: "Piano" },
] as unknown as Parameters<typeof cleanChoice>[0];

describe("part mute and volume", () => {
  it("hears every part by default, shown or not", () => {
    const c: PartChoice = { practise: "P2", shown: ["P1", "P2"] };
    expect(heard(c, "P2")).toBe(true);
    expect(heard(c, "P1")).toBe(true);
    expect(heard(c, "P3")).toBe(true);
    expect(heardOthers(parts, c)).toEqual(["P1", "P3"]);
  });

  it("hears a part without showing it, and mutes a shown one, independently", () => {
    const c: PartChoice = { practise: "P2", shown: ["P1", "P2"], mix: { P1: { muted: true }, P3: { muted: false, volume: 120 } } };
    expect(heardOthers(parts, c)).toEqual(["P3"]);
    expect(partGain(c, "P1")).toBe(0);
    expect(partGain(c, "P3")).toBeCloseTo(1.2);
    expect(partGain(c, "P2")).toBe(1);
    expect(choiceLabel(parts, c)).toBe("Cello + 2"); // one shown, one heard
  });

  it("can mute your own part, and treats volume 0 as silent", () => {
    const c: PartChoice = { practise: "P2", shown: ["P2"], mix: { P2: { muted: true }, P1: { volume: 0, muted: false }, P3: { muted: true } } };
    expect(partGain(c, "P2")).toBe(0);
    expect(heardOthers(parts, c)).toEqual([]);
  });

  it("keeps a saved mix for parts that exist, clamped, and drops junk", () => {
    const saved = { practise: "P2", shown: ["P2"], mix: { P1: { muted: false, volume: 999 }, P9: { muted: false }, P3: "x" } } as unknown as PartChoice;
    expect(cleanChoice(parts, saved)).toEqual({ practise: "P2", shown: ["P2"], mix: { P1: { muted: false, volume: 150 } } });
    expect(cleanChoice(parts, { practise: "P2", shown: ["P2"] })).toEqual({ practise: "P2", shown: ["P2"] }); // older saves
  });

  it("knows when only the sound changed, so the score isn't laid out again", () => {
    const a: PartChoice = { practise: "P2", shown: ["P1", "P2"] };
    expect(sameLayout(a, { ...a, mix: { P3: { muted: false } } })).toBe(true);
    expect(sameLayout(a, { practise: "P1", shown: ["P1", "P2"] })).toBe(false);
    expect(sameLayout(a, { practise: "P2", shown: ["P2"] })).toBe(false);
  });
});

describe("part volume on your own SoundFont and MIDI out", () => {
  class Rec extends MidiVoice {
    sent: number[][] = [];
    protected send(bytes: number[]): void {
      this.sent.push(bytes);
    }
  }
  it("sets the channel volume, without changing how hard notes are played", () => {
    const v = new Rec({ currentTime: 0 } as unknown as BaseAudioContext);
    v.note("piano", 1, 60, 1, 0.5, 0.55, 0.5);
    v.note("piano", 1, 62, 2, 0.5, 0.55, 0.5);
    v.note("piano", 1, 64, 3, 0.5, 0.55, 1.5);
    const vols = v.sent.filter((b) => b[0] === 0xb0 && b[1] === 7).map((b) => b[2]);
    expect(vols).toEqual([100, 50, 127]); // first set, then only when it changes; tops out at 127
    expect(v.sent.filter((b) => b[0] === 0x90).map((b) => b[2])).toEqual([80, 80, 80]);
  });
});

describe("playback with part volumes", async () => {
  const { Player } = await import("../src/core/player");
  const { parseScore } = await import("../src/core/score");
  const { scoreXml } = await import("./synth");
  it("plays each part at its volume and sends nothing for a muted part", async () => {
    const calls: { gain: number; key: string }[] = [];
    const sounds = { recheck() {}, stopOutside: () => 0, play: (...a: unknown[]) => (calls.push({ gain: a[9] as number, key: (a[8] as { key: string }).key }), true) };
    const ctx = { state: "running", currentTime: 0, destination: {} };
    const a = parseScore(scoreXml());
    const b = parseScore(scoreXml());
    b.partId = "B";
    const c = parseScore(scoreXml());
    c.partId = "C";
    const p = new Player(ctx as unknown as AudioContext, {} as AudioNode, sounds as never);
    ctx.currentTime = 0;
    await p.play({ parts: [a, b, c], gains: [1, 0.4, 0], fromMeasure: 0, toMeasure: a.measures.length - 1, tempoFactor: 100, countIn: false, loop: false, click: 0 });
    p.stop();
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.some((x) => x.key === "C")).toBe(false);
    expect(new Set(calls.filter((x) => x.key === "B").map((x) => x.gain))).toEqual(new Set([0.4]));
    expect(new Set(calls.filter((x) => x.key === a.partId).map((x) => x.gain))).toEqual(new Set([1]));
  });
});
