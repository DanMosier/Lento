/**
 * Changing how fast a score is written: every tempo in it, scaled by one factor. Used by Practice's "Save as default
 * tempo", so the speed chosen there becomes the score's own 100%.
 */
import { DEFAULT_TEMPO, forgetTempos } from "./score";

/** How slow and how fast a score can be played, as a share of its written tempo. */
const SPEEDS = { min: 0.1, max: 2 };

/** The whole beats a minute that can be chosen where the score is written at `written`. */
export function bpmLimits(written: number): { min: number; max: number } {
  return { min: Math.max(1, Math.ceil(written * SPEEDS.min)), max: Math.max(1, Math.floor(written * SPEEDS.max)) };
}

/**
 * The speed (1: as written) that plays music written at `written` at `bpm`, kept within the limits; null when `bpm`
 * isn't a number. The written tempo as it is shown, rounded, is exactly 1.
 */
export function speedFor(bpm: unknown, written: number): number | null {
  const n = Math.round(Number(bpm));
  if (!n) return null;
  if (n === Math.round(written)) return 1;
  const { min, max } = bpmLimits(written);
  return Math.max(min, Math.min(max, n)) / written;
}

const round = (n: number): string => String(Math.max(1, Math.round(n)));

/**
 * Multiplies every tempo in `doc` by `factor`: the sound tempo players follow (`<sound tempo>`) and the number in
 * every metronome mark (♩ = 72 becomes ♩ = 61 at 0.85), each rounded to a whole number. Words like "Allegro" stay.
 * A score with no tempo at all gets one: ♩ = `base` (the speed it was played at, default 90) × factor at the start of the first part, with a
 * silent sound tempo at the start of every other part, so whichever part is practised plays at it.
 * Returns how many tempo values changed (or were added).
 */
export function scaleTempos(doc: Document, factor: number, base = DEFAULT_TEMPO): number {
  if (!(factor > 0) || !Number.isFinite(factor)) throw new Error("That tempo can't be saved.");
  forgetTempos(doc);
  let changed = 0;
  for (const snd of Array.from(doc.getElementsByTagName("sound"))) {
    const t = parseFloat(snd.getAttribute("tempo") ?? "");
    if (!(t > 0)) continue;
    snd.setAttribute("tempo", round(t * factor));
    changed++;
  }
  for (const met of Array.from(doc.getElementsByTagName("metronome"))) {
    const pm = Array.from(met.children).find((c) => c.localName === "per-minute");
    const text = pm?.textContent ?? "";
    const m = /\d+(?:\.\d+)?/.exec(text);
    if (!pm || !m || !(+m[0] > 0)) continue; // e.g. ♩ = ♪ (a metric modulation) has no number
    pm.textContent = text.slice(0, m.index) + round(+m[0] * factor) + text.slice(m.index + m[0].length);
    changed++;
  }
  if (!changed) changed = addTempo(doc, base * factor);
  return changed;
}

/** Puts a first tempo in a score that has none (see scaleTempos). */
function addTempo(doc: Document, bpm: number): number {
  const parts = Array.from(doc.documentElement?.children ?? []).filter((c) => c.localName === "part");
  const value = round(bpm);
  parts.forEach((part, i) => {
    const m = Array.from(part.children).find((c) => c.localName === "measure");
    if (!m) return;
    const ns = m.namespaceURI;
    const make = (tag: string, text?: string) => {
      const el = doc.createElementNS(ns, tag);
      if (text != null) el.textContent = text;
      return el;
    };
    const snd = make("sound");
    snd.setAttribute("tempo", value);
    let add: Element = snd;
    if (i === 0) {
      const dir = make("direction");
      dir.setAttribute("placement", "above");
      const dt = make("direction-type");
      const met = make("metronome");
      met.append(make("beat-unit", "quarter"), make("per-minute", value));
      dt.append(met);
      dir.append(dt, snd);
      add = dir;
    }
    // after the measure's opening print and attributes, before its first note
    const before = Array.from(m.children).find((c) => c.localName !== "print" && c.localName !== "attributes") ?? null;
    m.insertBefore(add, before);
  });
  return parts.length ? 1 : 0;
}
