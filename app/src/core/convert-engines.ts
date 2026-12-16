/**
 * Which OMR engines the PC uses to turn PDFs into MusicXML, in what order, and whether it tries the next one when a
 * result looks wrong. Set in Settings › PDF conversion engines, kept on this device and saved to the library folder
 * as lento-convert.json, which the PC's watcher reads before each batch (lento_library/cli.py engine_args).
 * Pure functions plus two tiny storage helpers, so it's cheap and tested (test/convert-engines.test.ts).
 */
import { store } from "./app";

export const ENGINE_SETTINGS_FILE = "lento-convert.json";
const KEY = "convertEngines";
const PENDING = "convertEngines.pending"; // changed here but not yet saved to Drive

export interface EngineInfo {
  id: string;
  name: string;
  text: string;
}

/** Every engine the PC side knows. A new one only needs a line here (and its runner on the PC). */
export const ENGINES: EngineInfo[] = [
  { id: "homr", name: "homr", text: "About 15 s a page and the most accurate in our tests. Uses the PC's graphics card." },
  { id: "legato", name: "Legato-2", text: "An AI model that reads a line of music at a time. Slow (about 90 s a page) and less accurate in tests, but it reads differently, so it can rescue a piece homr gets wrong." },
  { id: "audiveris", name: "Audiveris", text: "A classic reader that needs no graphics card. About 30 s a page; weaker on phone photos and small print." },
  { id: "flat", name: "Flat (paid)", text: "Flat's online reader: your PC uploads the PDF and gets MusicXML back, about 30 s a page. Each page costs a Flat credit (10 to 33 cents), so it is best kept as a rescue engine after homr. Needs your Flat API token below." },
];

/** Engines added after people had saved settings: they start off, so an update never turns on something that costs. */
const START_OFF = ["flat"];

/**
 * off: only the first engine is used. unreliable: the next is tried when a result is likely wrong (under 80% of bars
 * look right, or the layout was lost). review: the next is tried whenever a result is flagged for checking (under 95%).
 */
export type Fallback = "off" | "unreliable" | "review";
export const FALLBACKS: Fallback[] = ["off", "unreliable", "review"];

export interface EngineSettings {
  /** Every known engine, first choice first. */
  order: string[];
  /** Engines left out (never tried). */
  off: string[];
  fallback: Fallback;
  /** Read every PDF a second time with another engine and flag the bars the two disagree on. */
  crosscheck: boolean;
  /** Clean crooked, faint, blurred or small-print PDFs before reading them (a copy; the PDF itself is kept). */
  cleanup: boolean;
}

export const DEFAULT_ENGINES: EngineSettings = { order: ENGINES.map((e) => e.id), off: [...START_OFF], fallback: "off", crosscheck: false, cleanup: true };

const known = (id: unknown): id is string => typeof id === "string" && ENGINES.some((e) => e.id === id);

/** Anything (saved here, or read from Drive) to valid settings: known engines only, each once, all of them listed. */
export function cleanEngineSettings(raw: unknown): EngineSettings {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  // the file in Drive has "order" from this app; "engines" (the ones in use) is what the PC reads
  const given = Array.isArray(r.order) ? r.order : Array.isArray(r.engines) ? r.engines : [];
  const order: string[] = [];
  for (const id of given) if (known(id) && !order.includes(id)) order.push(id);
  const added = ENGINES.filter((e) => !order.includes(e.id)).map((e) => e.id); // not in what was saved
  order.push(...added);
  let off: string[] = Array.isArray(r.off) ? r.off.filter(known) : [];
  if (!Array.isArray(r.order) && Array.isArray(r.engines)) off = order.filter((id) => !(r.engines as unknown[]).includes(id));
  off.push(...added.filter((id) => START_OFF.includes(id)));
  off = order.filter((id) => off.includes(id));
  if (off.length >= order.length) off = off.slice(1); // at least one engine stays on
  const fallback = FALLBACKS.includes(r.fallback as Fallback) ? (r.fallback as Fallback) : "off";
  return { order, off, fallback, crosscheck: r.crosscheck === true, cleanup: true }; // poor scans are always cleaned first (no setting since 2026-12)
}

/** The engines in use, first choice first. */
export const enginesInUse = (s: EngineSettings): string[] => s.order.filter((id) => !s.off.includes(id));

/** Moves an engine up (-1) or down (+1) the order. */
export function moveEngine(s: EngineSettings, id: string, by: -1 | 1): EngineSettings {
  const i = s.order.indexOf(id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= s.order.length) return s;
  const order = [...s.order];
  [order[i], order[j]] = [order[j], order[i]];
  return { ...s, order };
}

/** Turns an engine on or off. The last one in use can't be turned off. */
export function setEngineOn(s: EngineSettings, id: string, on: boolean): EngineSettings {
  if (on) return { ...s, off: s.off.filter((x) => x !== id) };
  if (s.off.includes(id) || enginesInUse(s).length <= 1) return s;
  return { ...s, off: s.order.filter((x) => x === id || s.off.includes(x)) };
}

export const engineName = (id: string): string => ENGINES.find((e) => e.id === id)?.name ?? id;

/** What goes into lento-convert.json. The PC reads `engines`, `fallback`, `crosscheck` and `cleanup`; `order` and
 * `off` restore this screen. */
export function engineFile(s: EngineSettings, when = new Date()): object {
  return {
    engines: enginesInUse(s),
    fallback: s.fallback,
    crosscheck: s.crosscheck,
    cleanup: s.cleanup ? "auto" : "off",
    order: s.order,
    off: s.off,
    updated: when.toISOString(),
  };
}

/** One plain sentence on what the PC will do. installed: from the PC's status, when it said. */
export function describeEngines(s: EngineSettings, installed?: Record<string, boolean>): string {
  const extra = (s.cleanup ? " Poor scans are cleaned first." : "") + (s.crosscheck ? " Every PDF is also read by a second engine, and bars they disagree on are flagged." : "");
  return describeOrder(s, installed) + extra;
}

function describeOrder(s: EngineSettings, installed?: Record<string, boolean>): string {
  const use = enginesInUse(s);
  const missing = (id: string) => installed?.[id] === false;
  const first = engineName(use[0]);
  if (s.fallback === "off" || use.length === 1) {
    const only = `Your PC converts every PDF with ${first}`;
    return missing(use[0]) ? `${only}, but it isn't installed there, so conversions will fail.` : `${only}.`;
  }
  const rest = use.slice(1).map(engineName).join(", then ");
  const when = s.fallback === "unreliable" ? "looks likely to be wrong" : "is flagged for checking";
  const gone = use.filter(missing).map(engineName);
  const note = gone.length ? ` ${gone.join(" and ")} ${gone.length > 1 ? "aren't" : "isn't"} installed on your PC, so ${gone.length > 1 ? "they're" : "it's"} skipped.` : "";
  return `Your PC tries ${first} first. When its result ${when} (or it fails), it tries ${rest}, and keeps whichever reading looks best.${note}`;
}

export const engineSettings = (): EngineSettings => cleanEngineSettings(store.get(KEY) ?? DEFAULT_ENGINES);

/** Saves on this device and marks it as still to go to Drive (saveEnginesDone clears that). */
export function saveEngineSettings(s: EngineSettings): EngineSettings {
  const clean = cleanEngineSettings(s);
  store.set(KEY, clean);
  store.set(PENDING, true);
  return clean;
}

export const enginesPending = (): boolean => store.get<boolean>(PENDING) === true;
export const saveEnginesDone = (): void => store.set(PENDING, false);

/** Settings read from Drive (another device changed them) replace this device's copy. */
export function takeDriveEngines(raw: unknown): EngineSettings {
  const clean = cleanEngineSettings(raw);
  store.set(KEY, clean);
  store.set(PENDING, false);
  return clean;
}
