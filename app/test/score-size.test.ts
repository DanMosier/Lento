import { describe, expect, it } from "vitest";
import { scoreSize } from "../src/core/score-size";

describe("scoreSize", () => {
  it("says how big a score is, leaving out what isn't known", () => {
    expect(scoreSize(20, 547)).toBe("20 instruments · 547 bars");
    expect(scoreSize(1, 1)).toBe("1 instrument · 1 bar");
    expect(scoreSize(undefined, 32)).toBe("32 bars");
    expect(scoreSize()).toBe("");
  });
});
