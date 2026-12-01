import { describe, expect, it } from "vitest";
import { barsLabel, cleanCountInBars } from "../src/core/count-in";

describe("count-in length setting", () => {
  it("keeps whole bars from 1 to 4", () => {
    expect(cleanCountInBars(2)).toBe(2);
    expect(cleanCountInBars("3")).toBe(3);
    expect(cleanCountInBars(2.6)).toBe(3);
    expect(cleanCountInBars(9)).toBe(4);
  });

  it("falls back to 1 bar for anything else", () => {
    for (const v of [0, -2, "abc", null, undefined, NaN]) expect(cleanCountInBars(v)).toBe(1);
  });

  it("names the length", () => {
    expect(barsLabel(1)).toBe("1 bar");
    expect(barsLabel(3)).toBe("3 bars");
  });
});
