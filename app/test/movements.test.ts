import { describe, expect, it } from "vitest";
import { barNames, findMovements, movementAt, shortRange } from "../src/core/movements";
import { parseScore } from "../src/core/score";
import { suiteXml } from "../e2e/scores";

const doc = (xml: string) => new DOMParser().parseFromString(xml, "application/xml");
const found = (numbers: string[], xml = "<score-partwise/>") => findMovements(numbers, doc(xml)).map((m) => `${m.name}@${m.start}`).join(" ");

describe("the movements of a score", () => {
  it("are none while the bars count on, whatever the half bars are called", () => {
    expect(found(["0", "1", "2", "3"])).toBe("");
    expect(found(["1", "2", "X1", "3", "4"])).toBe("");
    expect(found(["1", "2", "0", "3", "4"])).toBe(""); // a half bar numbered 0
  });
  it("start where the numbers do, at 1 or at a pickup bar", () => {
    expect(found(["1", "2", "3", "0", "1", "2", "X1", "3", "1", "2"])).toBe("Movement 1@0 Movement 2@3 Movement 3@8");
  });
  it("are named by their titles, with a second minuet that counts on from the first", () => {
    const s = parseScore(suiteXml());
    expect(s.movements).toEqual([{ name: "Prélude", start: 0 }, { name: "Menuet I", start: 3 }, { name: "Menuet II", start: 5 }, { name: "Movement 4", start: 7 }]);
    expect(s.measures).toEqual(["Prélude m. 1", "Prélude m. 2", "Prélude m. 3", "Menuet I m. 1", "Menuet I m. 2", "Menuet II m. 3", "Menuet II m. 4", "Movement 4 m. 1", "Movement 4 m. 2"]);
    expect(s.measureRange("Menuet I m. 1", "Menuet I m. 2")).toEqual([3, 4]); // not the Prélude's 1 to the last 2
    expect(s.notes[s.notes.length - 1].measure).toBe("Movement 4 m. 2");
  });
});

it("a range says its movement once", () => {
  expect(shortRange("3", "8")).toBe("m. 3–8");
  expect(shortRange("Courante m. 3", "Courante m. 8")).toBe("Courante m. 3–8");
  expect(shortRange("Menuet I m. 3", "Menuet II m. 8")).toBe("Menuet I m. 3–Menuet II m. 8");
  expect(barNames(["1"], [])).toEqual(["1"]);
  expect(movementAt([], 3)).toBe(-1);
});
