/**
 * The speed trainer: loop a passage, listen to each pass, and raise the tempo a step after enough clean ones, up to a
 * target. A pass with mistakes keeps the tempo; two in a row step it back. Without listening, every pass counts as
 * clean. No page or audio code here.
 */
import type { Analysis, Status } from "./analyze";
import { problemSpots } from "./report";

export interface TrainerConfig {
  start: number; // percent of the written tempo
  target: number;
  step: number;
  need: number; // percent of notes that must be right for a clean pass
  times: number; // clean passes it takes at each tempo before it goes up
  listen: boolean; // false: nothing is recorded, and every pass counts as clean
  pause: number; // seconds the results stay up before the next pass; 0 waits for a tap
}

export const DEFAULT_TRAINER: TrainerConfig = { start: 60, target: 100, step: 5, need: 90, times: 1, listen: true, pause: 10 };

export interface PassSummary {
  tempo: number; // percent this pass was played at
  graded: number;
  good: number; // in tune (or slightly off) and on time
  percent: number;
  dragged: boolean; // played well below the set tempo
  clean: boolean;
}

const UNGRADED: Status[] = ["not_played", "double_stop", "score_suspect"];

/** How one pass went. `setBpm` is the tempo it was played at (quarter notes a minute). */
export function judgePass(a: Analysis, tempo: number, setBpm: number, need: number): PassSummary {
  const graded = a.results.filter((r) => !UNGRADED.includes(r.status));
  const good = graded.filter((r) => (r.status === "in_tune" || r.status === "slightly_off") && !r.timing).length;
  const percent = graded.length ? Math.round((100 * good) / graded.length) : 0;
  const dragged = a.tempoBpm !== null && a.tempoBpm < 0.9 * setBpm;
  return { tempo, graded: graded.length, good, percent, dragged, clean: graded.length > 0 && percent >= need && !dragged };
}

/** How a pass's percent is worked out, in words. Keep it in step with judgePass. */
export const scoreFormula = (p: PassSummary, a: Analysis): string =>
  `${p.percent}% = ${p.good} right ÷ ${p.graded} notes checked. Right means in tune or slightly off (within ${a.settings.okCents} cents) and also on time (within ${a.settings.timingMs} ms).`;

/** What a pass counts as when nothing listens to it. */
export const unheardPass = (tempo: number): PassSummary => ({ tempo, graded: 0, good: 0, percent: 100, dragged: false, clean: true });

export interface PassDetails {
  mistakes: string[]; // "2 missed", "1 late": only the kinds there were
  spots: { where: string; what: string }[]; // the measures that need the most work, worst first
}

/** What went wrong in a pass, short enough to read between two passes. */
export function passDetails(a: Analysis): PassDetails {
  const graded = a.results.filter((r) => !UNGRADED.includes(r.status));
  const kinds: [string, number][] = [
    ["out of tune", graded.filter((r) => r.status === "out_of_tune").length],
    ["wrong", graded.filter((r) => r.status === "wrong_note").length],
    ["missed", graded.filter((r) => r.status === "missed").length],
    ["early", graded.filter((r) => r.timing === "early").length],
    ["late", graded.filter((r) => r.timing === "late").length],
  ];
  return {
    mistakes: kinds.filter(([, n]) => n).map(([kind, n]) => `${n} ${kind}`),
    spots: problemSpots(a).map((s) => ({
      where: s.fromMeasure === s.toMeasure ? `Measure ${s.fromMeasure}` : `Measures ${s.fromMeasure}–${s.toMeasure}`,
      what: s.notes.slice(0, 3).join("; ") + (s.notes.length > 3 ? `; and ${s.notes.length - 3} more` : ""),
    })),
  };
}

/** "again": a clean pass, but this tempo needs more of them. */
export type Verdict = "up" | "again" | "same" | "down" | "done";

export class SpeedTrainer {
  tempo: number;
  passes: PassSummary[] = [];
  /** Clean passes at this tempo since it was last changed. */
  cleanHere = 0;
  private misses = 0;

  constructor(readonly cfg: TrainerConfig) {
    this.tempo = Math.min(cfg.start, cfg.target);
  }

  /** The fastest clean pass heard so far, or null. */
  get best(): number | null {
    if (!this.cfg.listen) return null;
    const clean = this.passes.filter((p) => p.clean).map((p) => p.tempo);
    return clean.length ? Math.max(...clean) : null;
  }

  /** Records a pass and sets the tempo for the next one. */
  next(p: PassSummary): Verdict {
    this.passes.push(p);
    if (p.clean) {
      this.misses = 0;
      if (++this.cleanHere < this.cfg.times) return "again";
      if (this.tempo >= this.cfg.target) return "done";
      this.tempo = Math.min(this.cfg.target, this.tempo + this.cfg.step);
      this.cleanHere = 0;
      return "up";
    }
    if (++this.misses < 2) return "same";
    this.misses = 0;
    const lower = Math.max(Math.min(this.cfg.start, this.cfg.target), this.tempo - this.cfg.step);
    if (lower === this.tempo) return "same";
    this.tempo = lower;
    this.cleanHere = 0;
    return "down";
  }
}
