import { describe, expect, it } from "vitest";
import { defaultPart } from "../src/core/score";

const parts = (...names: string[]) => names.map((name, i) => ({ id: `P${i + 1}`, name }));

describe("defaultPart", () => {
  it("picks the cello part under its English, Italian or French name", () => {
    for (const cello of ["Cello", "Violoncello", "Violoncelli", "Violoncelle", "Celli", "Cellos", "Vc."]) {
      expect(defaultPart(parts("Flauto 1", "Viole", cello, "Contrabbassi")).name).toBe(cello);
    }
  });

  it("falls back to the first part", () => {
    expect(defaultPart(parts("Flute", "Violin")).name).toBe("Flute");
  });
});
