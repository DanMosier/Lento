import { describe, expect, it } from "vitest";
import { barsAhead } from "../src/practice/next-bars";

const ahead = (order: number[], at: number, loop = false) => barsAhead({ order, loop }, at).map((b) => `${b.bar}${b.jump ? "!" : ""}`).join(" ");

describe("the next bars", () => {
  it("are the next four on the page, and fewer near the end", () => {
    expect(ahead([0, 1, 2, 3, 4, 5], 0)).toBe("1 2 3 4");
    expect(ahead([0, 1, 2, 3, 4, 5], 3)).toBe("4 5");
    expect(ahead([0, 1, 2, 3, 4, 5], 5)).toBe("");
  });
  it("follow a repeat back, then skip to the second ending", () => {
    const order = [0, 1, 2, 3, 0, 1, 2, 4, 5]; // bar 3 is the first ending, 4 the second
    expect(ahead(order, 2)).toBe("3 0! 1 2");
    expect(ahead(order, 5)).toBe("2 4! 5");
  });
  it("list a bar once when a short repeat brings it round twice", () => {
    expect(ahead([0, 1, 0, 1, 2], 0)).toBe("1 0! 2");
  });
  it("go round again in a loop", () => {
    expect(ahead([4, 5, 6, 7, 8], 3, true)).toBe("8 4! 5 6");
    expect(ahead([4], 0, true)).toBe("4!");
  });
});
