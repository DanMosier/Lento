/**
 * Turns a checked take into a compact written report for an AI model to comment on.
 * The model never hears the recording: it reads what the on-device analysis measured, so this report is all it knows.
 */
import type { Analysis, NoteResult } from "./analyze";
import { checkDynamics } from "./dynamics";
import { describe, problemSpots, summarize } from "./report";

export const AI_SYSTEM = `You are an experienced, encouraging string teacher (cello first, but any instrument) giving feedback on one practice take.

You can't hear the recording. You get a report from an automatic pitch and timing checker that compared the take with the score, note by note. Keep in mind how it can be wrong:
- Pitch is measured in cents from equal temperament against the player's A. A few notes can be mismeasured (vibrato, a scratchy start, a fast passage); trust patterns over single notes.
- "Score may be wrong" notes were all off by the same interval; the sheet music (made by music recognition software) was probably misread, so don't blame the player.
- Timing is measured against the player's own steady tempo. Real bowing is rarely closer than about 60 ms, so small timing flags matter less than a clear rushing or dragging trend.
- Double stops: only one note of each is measured.
- Dynamics, when listed, compare the take's loudness with itself only, in dB. The microphone, the room and the string played on all colour it, so mention them only for a clear pattern, and never say how loud a passage was in itself.

Write for the player, in plain words, in this shape:
1. One or two sentences on how the take went overall, starting with something specific they did well.
2. The two or three most useful things to work on, most important first. For each: where (measure numbers), what the numbers show (for example "the F#s are about 20 cents sharp" or "you rush the sixteenths"), the likely cause on the instrument (finger placement, a shift, string crossing, bow distribution, counting), and one concrete way to practise it (a drone or open-string check, slow practice, a rhythm variation, a metronome setting, practising the shift on its own). Tie tempos to the player's actual tempo.
3. One short line on what to do in the next session.

Keep it under about 250 words. Use short paragraphs or a numbered list, no tables, no headings. Use note names as written in the report (C4 is middle C; the cello's open strings are C2, G2, D3 and A3). Don't repeat the report back; interpret it. If the take went very well, say so and keep it short. If asked a follow-up question, answer it directly and briefly.`;

const sign = (v: number) => `${v > 0 ? "+" : ""}${Math.round(v)}`;
const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
const isGraded = (r: NoteResult) => r.status !== "not_played" && r.status !== "double_stop" && r.status !== "score_suspect";

/** Patterns across the whole take, which single-note lists hide. */
function tendencies(a: Analysis): string[] {
  const out: string[] = [];
  const played = a.results.filter(isGraded);
  const measured = played.filter((r) => r.cents !== null && r.status !== "wrong_note");

  // Pitches that are off the same way every time point at a finger placement, not a slip.
  const byPitch = new Map<string, number[]>();
  for (const r of measured) byPitch.set(r.written, [...(byPitch.get(r.written) ?? []), r.cents!]);
  const leaning = [...byPitch.entries()]
    .filter(([, c]) => c.length >= 3 && Math.abs(mean(c)) >= 8)
    .sort((p, q) => Math.abs(mean(q[1])) - Math.abs(mean(p[1])))
    .slice(0, 8);
  if (leaning.length)
    out.push(`Pitches off the same way each time (average cents, times played): ${leaning.map(([n, c]) => `${n} ${sign(mean(c))} (${c.length}x)`).join(", ")}.`);

  // Intonation after a leap (often a shift) against after a step.
  const prev = new Map(a.results.map((r, i) => [r.index, a.results[i - 1]]));
  const afterLeap: number[] = [];
  const afterStep: number[] = [];
  for (const r of measured) {
    const p = prev.get(r.index);
    if (!p || p.status === "not_played") continue;
    (Math.abs(r.writtenMidi - p.writtenMidi) >= 5 ? afterLeap : afterStep).push(Math.abs(r.cents!));
  }
  if (afterLeap.length >= 3 && afterStep.length >= 3)
    out.push(
      `Average pitch error after a leap of a 4th or more: ${Math.round(mean(afterLeap))} cents (${afterLeap.length} notes); after smaller steps: ${Math.round(mean(afterStep))} cents (${afterStep.length} notes).`,
    );

  // Rushing or dragging, by note length.
  const timed = played.filter((r) => r.timingMs !== null);
  const short = timed.filter((r) => r.note.duration <= 0.5).map((r) => r.timingMs!);
  const long = timed.filter((r) => r.note.duration >= 1).map((r) => r.timingMs!);
  const parts: string[] = [];
  if (short.length >= 4) parts.push(`eighths and shorter ${sign(mean(short))} ms (${short.length} notes)`);
  if (long.length >= 4) parts.push(`quarters and longer ${sign(mean(long))} ms (${long.length} notes)`);
  if (parts.length) out.push(`Average timing (minus is early, plus is late): ${parts.join("; ")}.`);
  return out;
}

/** "m3", or "Courante m. 3" as it is. */
const bar = (name: string): string => (name.includes(" ") ? name : `m${name}`);

/** Measures that had problems, one line each, in order. */
function measureLines(a: Analysis, limit = 40): string[] {
  const rows = new Map<number, NoteResult[]>();
  for (const r of a.results) if (r.status !== "not_played") rows.set(r.note.measureIndex, [...(rows.get(r.note.measureIndex) ?? []), r]);
  const lines: string[] = [];
  for (const [m, rs] of [...rows.entries()].sort((p, q) => p[0] - q[0])) {
    const bad = rs.filter((r) => isGraded(r) && (r.status !== "in_tune" || r.timing));
    if (!bad.length) continue;
    const cents = rs.filter((r) => isGraded(r) && r.cents !== null && r.status !== "wrong_note").map((r) => r.cents!);
    const avg = cents.length ? `, average ${sign(mean(cents))} cents` : "";
    lines.push(`${bar(a.score.measures[m])} (${rs.length} notes${avg}): ${bad.map(describe).join("; ")}`);
    if (lines.length === limit) {
      lines.push(`(…more measures with issues not listed)`);
      break;
    }
  }
  return lines;
}

/** The report the model reads, for the first question about a take. */
export function takeReport(a: Analysis, caveats: string[] = []): string {
  const s = summarize(a);
  const set = a.settings;
  const lines = [
    `Piece: ${a.score.title}`,
    `Part: ${a.score.partName || "unnamed part"}`,
    `Played: ${s.span}, time signature ${a.score.timeSignature.join("/")}.`,
  ];
  if (a.tempoBpm) lines.push(`Tempo: ${s.tempo}`);
  lines.push(
    `Notes: ${s.pitch}`,
    `Judged with: in tune within ±${set.goodCents} cents, slightly off within ±${set.okCents}, wrong note past ${set.wrongNoteCents}; early or late past ${set.timingMs} ms; A=${set.a4} Hz.`,
  );
  if (a.tuningOffsetCents !== null && Math.abs(a.tuningOffsetCents) >= 3) lines.push(`Overall the take sits ${sign(a.tuningOffsetCents)} cents from A=${set.a4}.`);
  if (s.scoreCheck) lines.push(`Score check: ${s.scoreCheck}`);
  if (s.doubleStops) lines.push(s.doubleStops);
  const t = tendencies(a);
  if (t.length) lines.push("", "Patterns:", ...t.map((x) => `- ${x}`));
  const spots = problemSpots(a, 4);
  if (spots.length) {
    lines.push("", "Worst spots (the app offers to loop these):");
    for (const sp of spots) {
      const where = sp.fromMeasure === sp.toMeasure ? bar(sp.fromMeasure) : `${bar(sp.fromMeasure)}-${sp.toMeasure}`;
      lines.push(`- ${where}: ${sp.notes.slice(0, 8).join("; ")}${sp.loopBpm ? ` (suggested loop tempo ${sp.loopBpm})` : ""}`);
    }
  }
  const d = checkDynamics(a);
  if (d?.checks.length) lines.push("", `Dynamics: ${d.headline}`, ...d.checks.slice(0, 20).map((c) => `- ${c.text}`), ...caveats.map((c) => `- Careful: ${c}`));
  const m = measureLines(a);
  if (m.length) lines.push("", "Every measure with an issue:", ...m);
  else lines.push("", "No note was flagged.");
  if (a.warnings.length) lines.push("", "Checker notes:", ...a.warnings.map((w) => `- ${w}`));
  return lines.join("\n");
}

/** The first message: the report, and what to do with it. */
export function firstQuestion(a: Analysis, caveats: string[] = []): string {
  return `Here is the checker's report on my take.\n\n${takeReport(a, caveats)}\n\nWhat should I work on?`;
}
