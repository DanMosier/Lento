/**
 * How many bars of clicks play before the music starts, when Practice's Count-in box is ticked. Set in Settings and
 * read by Practice each time it plays. Kept in core because two features share it, and features don't import each other.
 */
import { store } from "./app";

export const COUNT_IN_LIMITS = { min: 1, max: 4 };
export const DEFAULT_COUNT_IN_BARS = 1;

/** A whole number of bars from 1 to 4; anything else falls back to 1. */
export function cleanCountInBars(v: unknown): number {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < COUNT_IN_LIMITS.min) return DEFAULT_COUNT_IN_BARS;
  return Math.min(n, COUNT_IN_LIMITS.max);
}

export const countInBars = (): number => cleanCountInBars(store.get<number>("countInBars") ?? DEFAULT_COUNT_IN_BARS);

export function saveCountInBars(v: unknown): number {
  const bars = cleanCountInBars(v);
  store.set("countInBars", bars);
  return bars;
}

/** "1 bar", "2 bars". */
export const barsLabel = (bars: number): string => `${bars} bar${bars === 1 ? "" : "s"}`;
