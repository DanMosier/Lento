import { describe, expect, it } from "vitest";
import { detectAnyPitch, detectPitch, reading } from "../src/tuner/tuner";

describe("tuner", () => {
  it("reads note and cents from a bowed-string-like tone", () => {
    for (const [midi, cents] of [[36, 0], [43, -12], [57, 7], [69, 20]]) {
      const rate = 48000;
      const f = 440 * 2 ** ((midi - 69) / 12 + cents / 1200);
      const x = new Float32Array(4096);
      for (let i = 0; i < x.length; i++) for (let k = 1; k <= 8; k++) x[i] += Math.sin((2 * Math.PI * f * k * i) / rate) / k;
      const r = reading(detectPitch(x, rate)!, 440);
      expect(r.name + r.octave).toBe(["C2", "G2", "A3", "A4"][[36, 43, 57, 69].indexOf(midi)]);
      expect(Math.abs(r.cents - cents)).toBeLessThan(2);
    }
  });
});

describe("tuner range", () => {
  it("hears every note of a piano, to within 2 cents", () => {
    for (const rate of [44100, 48000])
      for (let midi = 21; midi <= 108; midi++) {
        const hz = 440 * 2 ** ((midi - 69 + 0.1) / 12); // 10 cents sharp
        const x = Float32Array.from({ length: 8192 }, (_, i) => {
          const p = (2 * Math.PI * hz * i) / rate;
          return 0.2 * Math.sin(p) + 0.15 * Math.sin(2 * p + 1) + 0.08 * Math.sin(3 * p + 2);
        });
        const got = detectAnyPitch(x, rate);
        expect(got, `midi ${midi}`).not.toBeNull();
        expect(Math.abs(1200 * Math.log2(got! / hz)), `midi ${midi} at ${rate}`).toBeLessThan(2);
      }
  });
  it("hears nothing in silence or noise", () => {
    expect(detectAnyPitch(new Float32Array(8192), 48000)).toBeNull();
    let seed = 1;
    const noise = Float32Array.from({ length: 8192 }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.5);
    expect(detectAnyPitch(noise, 48000)).toBeNull();
  });
});
