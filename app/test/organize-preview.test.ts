// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { drivePreviewUrl, firstBars } from "../src/library/preview";

const score = (bars: number) =>
  `<score-partwise><part-list><score-part id="P1"><part-name>Cello</part-name></score-part></part-list><part id="P1">${Array.from({ length: bars }, (_, i) => `<measure number="${i + 1}"/>`).join("")}</part></score-partwise>`;

describe("To file previews", () => {
  it("keeps only the first bars of a long score", () => {
    const { xml, total } = firstBars(score(40), 8);
    expect(total).toBe(40);
    expect(xml.match(/<measure /g)).toHaveLength(8);
    expect(xml).toContain("<part-name>Cello</part-name>");
  });
  it("leaves a short score alone", () => {
    expect(firstBars(score(5), 8)).toEqual({ xml: score(5), total: 5 });
  });
  it("uses Drive's viewer for PDFs", () => {
    expect(drivePreviewUrl("abc")).toBe("https://drive.google.com/file/d/abc/preview");
  });
});
