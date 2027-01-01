import { describe, expect, it } from "vitest";
import { bracketBars } from "../src/practice/range-brackets";

const whole = { from: 0, to: 9, last: 9, loop: false, pending: null };

describe("the brackets round the chosen measures", () => {
  it("mark the first and last one", () => {
    expect(bracketBars({ ...whole, from: 2, to: 5 })).toEqual([2, 5]);
    expect(bracketBars({ ...whole, to: 5 })).toEqual([0, 5]);
    expect(bracketBars({ ...whole, from: 4, to: 4 })).toEqual([4, 4]);
  });
  it("leave the whole piece alone unless it loops", () => {
    expect(bracketBars(whole)).toEqual([null, null]);
    expect(bracketBars({ ...whole, loop: true })).toEqual([0, 9]);
  });
  it("show only the start while a loop's end isn't chosen", () => {
    expect(bracketBars({ ...whole, from: 2, to: 5, pending: 7 })).toEqual([7, null]);
  });
});
