import { describe, expect, it } from "vitest";
import { parseScore } from "../src/core/score";
import { analyze, DEFAULT_SETTINGS } from "../src/practice/analyze";
import { trackPitch } from "../src/practice/pitch";
import { AI_SYSTEM, firstQuestion, takeReport } from "../src/practice/ai-prompt";
import { renderAnswer } from "../src/practice/ai-panel";
import { answerCost, costLabel, looksLikeClaudeKey, maskKey } from "../src/core/ai/settings";
import { render, scoreXml, type Take } from "./synth";

const run = (take: Take = {}) => {
  const score = parseScore(scoreXml());
  return analyze(score, trackPitch(render(score, take), 440), DEFAULT_SETTINGS);
};

describe("take report for the AI", () => {
  it("lists what went wrong, where, with the settings it was judged by", () => {
    const r = takeReport(run({ detune: { 2: 30, 7: -15, 16: 100 }, skip: [23], shiftMs: { 18: 200 } }));
    expect(r).toContain("Part: Violoncello");
    expect(r).toContain("in tune within ±10 cents");
    expect(r).toContain("F#3 30 cents sharp");
    expect(r).toContain("played Eb3");
    expect(r).toMatch(/missed/);
    expect(r).toContain("Worst spots");
    expect(r).toMatch(/^m\d+ \(/m); // one line per measure with an issue
  });

  it("says so when nothing was flagged, and stays short", () => {
    const r = takeReport(run());
    expect(r).toContain("No note was flagged.");
    expect(r.length).toBeLessThan(2000);
  });

  it("spots a pitch that is off the same way every time", () => {
    const a = run();
    const target = a.results.find((x) => x.status === "in_tune")!.written;
    const same = a.results.filter((x) => x.written === target && x.cents !== null);
    for (const x of same) x.cents = 22;
    if (same.length >= 3) expect(takeReport(a)).toContain(`${target} +22`);
  });

  it("the first question carries the report; the instructions warn about the checker's limits", () => {
    const a = run();
    expect(firstQuestion(a)).toContain(takeReport(a));
    expect(AI_SYSTEM).toContain("can't hear the recording");
    expect(AI_SYSTEM).toContain("Score may be wrong");
  });
});

describe("AI answer and settings helpers", () => {
  it("renders lists and bold without any HTML from the answer", () => {
    const div = document.createElement("div");
    div.append(renderAnswer("Good work.\n\n1. **Measure 3**: shift.\n2. Measure 5 <b>x</b>\n\n- a\n- b"));
    expect(div.querySelectorAll("ol li").length).toBe(2);
    expect(div.querySelectorAll("ul li").length).toBe(2);
    expect(div.querySelector("strong")!.textContent).toBe("Measure 3");
    expect(div.querySelector("b")).toBeNull();
    expect(div.textContent).toContain("<b>x</b>");
  });

  it("checks, hides and prices keys and answers", () => {
    expect(looksLikeClaudeKey("sk-ant-api03-" + "a".repeat(30))).toBe(true);
    expect(looksLikeClaudeKey("123.apps.googleusercontent.com")).toBe(false);
    expect(maskKey("sk-ant-api03-abcdefghijklmnop1234")).toBe("sk-ant-api…1234");
    expect(answerCost("claude-opus-5-5", 2000, 500)).toBeCloseTo(0.018);
    expect(costLabel(0.018)).toBe("about 2 cents");
    expect(costLabel(0.0004)).toBe("under 1 cent");
  });
});
