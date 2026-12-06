import { describe, expect, it } from "vitest";
import { withoutCheckMarks } from "../src/core/score";

const mark = (n: number, text = "check: broken slur left out") =>
  `<direction placement="above"><direction-type><words id="lento-check-${n}" color="#C05600" font-size="8">${text}</words></direction-type></direction>`;

describe("withoutCheckMarks", () => {
  it("takes away the converter's check marks and nothing else", () => {
    const dolce = `<direction><direction-type><words>dolce</words></direction-type></direction>`;
    const xml = `<measure number="1"><attributes/>${mark(1)}${dolce}<note/></measure><measure number="2">${mark(2, "check: a &amp; b")}<note/></measure>`;
    expect(withoutCheckMarks(xml)).toBe(`<measure number="1"><attributes/>${dolce}<note/></measure><measure number="2"><note/></measure>`);
  });
  it("hands back a score without marks as it is", () => {
    const xml = "<score-partwise/>";
    expect(withoutCheckMarks(xml)).toBe(xml);
  });
});
