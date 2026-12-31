/**
 * Listening to a converted score in the Review window, to hear wrong notes before approving it. Every part plays
 * with its instrument's sound, using the same player as Practice (core/player).
 *
 * Loaded only the first time Play is pressed, and the score is read into notes only then, so opening and paging
 * through reviews costs nothing extra. Sound packs download in the background; until one arrives that part plays
 * with the synth.
 */
import { sharedAudio } from "../core/app";
import { timed } from "../core/perf";
import { partInstrument, Player } from "../core/player";
import { roomOut } from "../core/room";
import { listParts, parseScore, type Score } from "../core/score";
import { holdSettings } from "../core/hold-settings";
import { inPlayedOrder, repeatOrder, type PlayedScore } from "../core/repeats";
import { measureAt } from "../core/tap";
import { SoundBank } from "../core/sounds";

let player: Player | null = null;
let sounds: SoundBank | null = null;
let parts: Score[] = [];
let played: PlayedScore | null = null; // the first part laid out with the repeats taken, when it has any
let partsOf: string | null = null; // the score text the parts were read from, so a fix makes them read again

/** Every part of the score that has notes, as the player wants them. */
export function readParts(xml: string): Score[] {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const all: Score[] = [];
  const holds = holdSettings();
  for (const p of listParts(doc)) {
    try {
      const s = parseScore(doc, p.id, undefined, holds);
      if (s.notes.length) all.push(s);
    } catch {
      /* a part that can't be read stays silent */
    }
  }
  return all;
}

/**
 * Starts playing `xml` from `fromMeasure` (1 = the first measure in the file), or from a tapped note, at `tempoFactor`. Resolves with the
 * number of measures, or throws if the score has nothing to play. `onEnd` runs when it reaches the end.
 */
export async function play(xml: string, fromMeasure: number, tempoFactor: number, onEnd: () => void, startAt?: { pageFirst: number; beat: number }): Promise<number> {
  return timed("review-play", async () => {
    if (!player) {
      const ctx = sharedAudio();
      sounds = new SoundBank(ctx);
      player = new Player(ctx, roomOut(ctx), sounds);
    }
    if (partsOf !== xml) {
      parts = readParts(xml);
      partsOf = xml;
      const insts = parts.map(partInstrument);
      setTimeout(() => void sounds?.want(insts), 0);
    }
    if (!parts.length) throw new Error("This score has no notes to play.");
    const s = parts[0];
    const last = s.measures.length - 1;
    let from = Math.max(0, Math.min(last, fromMeasure - 1));
    let fromBeat: number | undefined;
    if (startAt) {
      // a tapped note: its beat counts from the first bar drawn (a long score is drawn a page of bars at a time)
      fromBeat = (s.measureStarts[startAt.pageFirst] ?? 0) + startAt.beat;
      from = measureAt(s.measureStarts, fromBeat);
    }
    player.onEnd = onEnd;
    // with repeats: the whole score in the order it's played, from the first time it reaches the chosen place
    const order = repeatOrder(s.doc, s.measures.length, 0, last);
    const inOrder = order ? parts.map((p) => inPlayedOrder(p, order, s)) : [];
    const at = inOrder[0]?.playedBeat(fromBeat ?? s.measureStarts[from]) ?? null;
    played = at === null ? null : inOrder[0];
    const heard = played ? inOrder : parts;
    const holds = holdSettings(); // Settings may have changed since the parts were read
    for (const p of heard) p.setHolds(holds);
    const where = played && at !== null ? { fromMeasure: 0, fromBeat: at, toMeasure: played.measures.length - 1 } : { fromMeasure: from, fromBeat, toMeasure: last };
    await player.play({ parts: heard, ...where, tempoFactor, countIn: false, loop: false, click: 0 });
    return last + 1;
  });
}

export function stop(): void {
  player?.stop();
}

/** The place in the score being heard now, in beats from its start (as written), or null when not playing. */
export function nowBeat(): number | null {
  const beat = player?.playing ? player.currentBeat() : null;
  return beat === null ? null : (played?.writtenBeat(beat) ?? beat);
}

/** The measure being heard now (its number as printed), or null when not playing. */
export function nowMeasure(): string | null {
  const beat = nowBeat();
  if (beat == null || !parts.length) return null;
  const s = parts[0];
  let i = 0;
  while (i + 1 < s.measureStarts.length && s.measureStarts[i + 1] <= beat + 1e-6) i++;
  return s.measures[i] ?? null;
}

export function isPlaying(): boolean {
  return !!player?.playing;
}
