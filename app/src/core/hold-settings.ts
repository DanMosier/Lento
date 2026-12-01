/**
 * The saved fermata and caesura lengths, set in Settings and read by Practice and Review each time they play or
 * check a recording. Kept in core because two features share it, and features don't import each other.
 */
import { store } from "./app";
import { cleanHolds, DEFAULT_HOLDS, type HoldSettings } from "./holds";

export const holdSettings = (): HoldSettings => cleanHolds({ ...DEFAULT_HOLDS, ...(store.get<Partial<HoldSettings>>("holds") ?? {}) });

export function saveHolds(h: Partial<HoldSettings>): HoldSettings {
  const v = cleanHolds({ ...holdSettings(), ...h });
  store.set("holds", v);
  return v;
}
