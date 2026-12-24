/** Counting through bars of rest: "5/10" in the fifth of ten. */
import type { Score } from "../core/score";

/** For each bar, how far it is into a run of full bars of rest ("" for a bar with something to play). */
export function restCounts(score: Pick<Score, "notes" | "measureStarts">): string[] {
  const { measureStarts: starts, notes } = score;
  const plays = starts.map(() => false);
  let bar = 0;
  for (const n of [...notes].sort((a, b) => a.beat - b.beat)) {
    while (bar + 1 < starts.length && starts[bar + 1] <= n.beat + 1e-6) bar++;
    plays[bar] = true;
    // a tied note sounds on into the bars after it
    for (let k = bar + 1; k < starts.length && starts[k] < n.beat + n.duration - 1e-6; k++) plays[k] = true;
  }
  const out = starts.map(() => "");
  for (let from = 0; from < starts.length; from++) {
    if (plays[from]) continue;
    let to = from;
    while (to < starts.length && !plays[to]) to++;
    for (let k = from; k < to; k++) out[k] = `${k - from + 1}/${to - from}`;
    from = to;
  }
  return out;
}
