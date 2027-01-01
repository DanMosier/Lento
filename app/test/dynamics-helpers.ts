/** Plays a score in a given order of measures (repeats), as Practice does, and checks its dynamics. */
import { inPlayedOrder } from "../src/core/repeats";
import { parseScore } from "../src/core/score";
import { analyze, DEFAULT_SETTINGS } from "../src/practice/analyze";
import { checkDynamics, type Dynamics } from "../src/practice/dynamics";
import { trackPitch } from "../src/practice/pitch";
import { render } from "./synth";

export function withPlayedOrder(xml: string, route: number[], db: (beat: number) => number): Dynamics {
  const page = parseScore(xml);
  const played = inPlayedOrder(page, route);
  return checkDynamics({ ...analyze(played, trackPitch(render(played, { db })), DEFAULT_SETTINGS), score: page })!;
}
