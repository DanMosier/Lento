/**
 * How long playback holds a fermata and pauses at a caesura or breath mark. MusicXML marks them with no length (a
 * <fermata>, or a <caesura> or <breath-mark> among a note's articulations), so how long they last is up to the
 * player. Plain values and labels only (no storage), so the score reader can use them; the saved setting is in
 * core/hold-settings.
 */
export interface HoldSettings {
  /** How many times its written length a note or rest under a fermata lasts (1 = not held). */
  fermata: number;
  /** Quarter notes of silence after a caesura. A breath mark pauses half as long. */
  caesura: number;
}
export const NO_HOLDS: HoldSettings = { fermata: 1, caesura: 0 };
export const DEFAULT_HOLDS: HoldSettings = { fermata: 2, caesura: 1 };
export const FERMATA_LIMITS = { min: 1, max: 4 };
export const CAESURA_LIMITS = { min: 0, max: 2 };

export function cleanHolds(h: Partial<HoldSettings> | null | undefined): HoldSettings {
  const f = Number(h?.fermata);
  const c = Number(h?.caesura);
  return {
    fermata: Number.isFinite(f) ? Math.max(FERMATA_LIMITS.min, Math.min(FERMATA_LIMITS.max, f)) : DEFAULT_HOLDS.fermata,
    caesura: Number.isFinite(c) ? Math.max(CAESURA_LIMITS.min, Math.min(CAESURA_LIMITS.max, c)) : DEFAULT_HOLDS.caesura,
  };
}

/** "held 2× as long"; 1 is "not held". */
export const fermataLabel = (f: number): string => (f <= 1 ? "not held" : `held ${f}× as long`);

/** "a pause of 1 beat", "a pause of half a beat"; 0 is "no pause". */
export function pauseLabel(beats: number): string {
  if (beats <= 0) return "no pause";
  if (beats === 0.5) return "a pause of half a beat";
  return `a pause of ${beats} beat${beats === 1 ? "" : "s"}`;
}
