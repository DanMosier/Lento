import { describe, expect, it } from "vitest";
import type { Analysis, NoteResult, Status } from "../src/practice/analyze";
import { DEFAULT_TRAINER, judgePass, passDetails, scoreFormula, SpeedTrainer, unheardPass, type PassSummary } from "../src/practice/trainer";

const pass = (tempo: number, clean: boolean): PassSummary => ({ tempo, graded: 10, good: clean ? 10 : 5, percent: clean ? 100 : 50, dragged: false, clean });

function analysis(statuses: Status[], timing: number[] = [], tempoBpm: number | null = 60): Analysis {
  const results = statuses.map((status, i) => ({ status, timing: timing.includes(i) ? "late" : null }) as unknown as NoteResult);
  return { results, tempoBpm } as unknown as Analysis;
}

describe("speed trainer", () => {
  it("steps up after clean passes and finishes at the target", () => {
    const t = new SpeedTrainer({ ...DEFAULT_TRAINER, start: 80, target: 90, step: 5, need: 90 });
    expect(t.next(pass(80, true))).toBe("up");
    expect(t.tempo).toBe(85);
    expect(t.next(pass(85, true))).toBe("up");
    expect(t.tempo).toBe(90);
    expect(t.next(pass(90, true))).toBe("done");
    expect(t.best).toBe(90);
  });

  it("keeps the tempo after one bad pass and steps back after two, never below the start", () => {
    const t = new SpeedTrainer({ ...DEFAULT_TRAINER, start: 60, target: 100, step: 10, need: 90 });
    t.next(pass(60, true));
    expect(t.next(pass(70, false))).toBe("same");
    expect(t.next(pass(70, false))).toBe("down");
    expect(t.tempo).toBe(60);
    t.next(pass(60, false));
    expect(t.next(pass(60, false))).toBe("same");
    expect(t.tempo).toBe(60);
  });

  it("asks for the set number of clean passes at each tempo", () => {
    const t = new SpeedTrainer({ ...DEFAULT_TRAINER, start: 60, target: 70, step: 10, times: 3 });
    expect(t.next(pass(60, true))).toBe("again");
    expect(t.next(pass(60, false))).toBe("same"); // a miss doesn't lose the clean one
    expect(t.next(pass(60, true))).toBe("again");
    expect(t.cleanHere).toBe(2);
    expect(t.next(pass(60, true))).toBe("up");
    expect([t.tempo, t.cleanHere]).toEqual([70, 0]);
    t.next(pass(70, true));
    t.next(pass(70, false));
    expect(t.next(pass(70, false))).toBe("down"); // two misses in a row: the count starts over at the lower tempo
    expect([t.tempo, t.cleanHere]).toEqual([60, 0]);
  });

  it("always goes up without listening, and claims no clean pass", () => {
    const t = new SpeedTrainer({ ...DEFAULT_TRAINER, start: 60, target: 70, step: 10, times: 2, listen: false });
    expect(["again", "up", "again", "done"]).toEqual([60, 60, 70, 70].map((tempo) => t.next(unheardPass(tempo))));
    expect(t.best).toBeNull();
  });

  it("judges a pass by right notes, timing and keeping up", () => {
    const ok: Status[] = ["in_tune", "in_tune", "slightly_off", "in_tune", "in_tune", "in_tune", "in_tune", "in_tune", "in_tune", "missed"];
    expect(judgePass(analysis(ok), 70, 60, 90)).toMatchObject({ percent: 90, clean: true });
    expect(judgePass(analysis(ok, [0]), 70, 60, 90)).toMatchObject({ percent: 80, clean: false }); // one late note
    expect(judgePass(analysis(ok, [], 50), 70, 60, 90)).toMatchObject({ dragged: true, clean: false }); // fell behind
    expect(judgePass(analysis([...ok, "not_played", "double_stop"]), 70, 60, 90).graded).toBe(10);
  });

  it("explains the score with the numbers it was judged by", () => {
    const a = { ...analysis(["in_tune", "slightly_off", "in_tune", "missed"], [0]), settings: { okCents: 25, timingMs: 100 } } as unknown as Analysis;
    expect(scoreFormula(judgePass(a, 70, 60, 90), a)).toBe(
      "50% = 2 right ÷ 4 notes checked. Right means in tune or slightly off (within 25 cents) and also on time (within 100 ms).",
    );
  });

  it("says what went wrong in a pass, and where", () => {
    const note = (measureIndex: number, status: Status, timing: "late" | null = null) =>
      ({ status, timing, timingMs: timing && 150, written: "D3", heard: null, cents: 30, note: { measureIndex } }) as unknown as NoteResult;
    const results = [note(0, "in_tune"), note(1, "missed"), note(3, "out_of_tune", "late"), note(3, "missed"), note(3, "double_stop")];
    const d = passDetails({ results, tempoBpm: 60, score: { measures: ["1", "2", "3", "4"] } } as unknown as Analysis);
    expect(d.mistakes).toEqual(["1 out of tune", "2 missed", "1 late"]);
    expect(d.spots[0]).toEqual({ where: "Measure 4", what: "D3 30 cents sharp and 150 ms late; D3 missed" });
    expect(d.spots[1].where).toBe("Measure 2");
  });
});
