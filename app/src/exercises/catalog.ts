/** The exercise types and keys the Exercises screen offers, and making the MusicXML for a choice. */
import { circle, label } from "./circle";
import type { Kind } from "./circle";
import { galamianDay } from "./galamian";
import { longTones } from "./longtones";
import { MODE_NAMES, keysFor } from "./music";
import type { Mode } from "./music";

export interface ExerciseType {
  id: string;
  name: string;
  allKeys: boolean; // can be made for all twelve keys at once
}
export const LONG_TONES = "longtones";
export const TYPES: ExerciseType[] = [
  { id: LONG_TONES, name: "Long tones (slow bow warmup)", allKeys: false },
  { id: "scale2", name: "Two-octave scale", allKeys: true },
  { id: "arpeggio2", name: "Two-octave arpeggio", allKeys: true },
  { id: "scale3", name: "Three-octave scale", allKeys: true },
  { id: "arpeggio3", name: "Three-octave arpeggio", allKeys: true },
  { id: "both2", name: "Two-octave scale and arpeggio", allKeys: true },
  { id: "both3", name: "Three-octave scale and arpeggio", allKeys: true },
  { id: "galamian", name: "Galamian day (full practice day)", allKeys: false },
];
export const MODES: Mode[] = ["major", "natural", "harmonic", "melodic"];
export const ALL = "all";

export interface Exercise {
  title: string;
  fileName: string;
  xml: string;
  sections?: string[]; // what a long tones pattern is made of
}

const cap = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());
const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/♯/g, "-sharp").replace(/♭/g, "-flat").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/**
 * Makes one exercise. keyId is a key's id for the mode (see keysFor), or ALL for the circle of fifths. The pattern and
 * its seed are for long tones only (see longtones.ts).
 */
export function makeExercise(typeId: string, mode: Mode, keyId: string, pattern = "full", seed = 0): Exercise {
  const type = TYPES.find((t) => t.id === typeId);
  if (!type) throw new Error(`Unknown exercise type: ${typeId}`);
  const keys = keysFor(mode);
  const all = keyId === ALL;
  if (all && !type.allKeys) throw new Error(`${type.name} is made one key at a time`);
  const chosen = all ? keys : keys.filter((k) => k.id === keyId);
  if (!chosen.length) throw new Error(`Unknown key: ${keyId}`);
  let title: string;
  let xml: string;
  let sections: string[] | undefined;
  if (typeId === "galamian") ({ title, xml } = galamianDay(chosen[0], mode));
  else if (typeId === LONG_TONES) ({ title, xml, sections } = longTones(chosen[0], mode, pattern, seed));
  else {
    const kinds: Kind[] = typeId.startsWith("both") ? ["scale", "arpeggio"] : typeId.startsWith("scale") ? ["scale"] : ["arpeggio"];
    const arpeggioOnly = kinds[0] === "arpeggio";
    const what = kinds.map(cap).join(" and ");
    const octs = typeId.endsWith("3") ? 3 : 2;
    const octWord = octs === 2 ? "Two" : "Three";
    if (all) {
      // Minor arpeggios are the same in every form of the minor scale.
      const q = mode === "major" ? "Major" : arpeggioOnly ? "Minor" : cap(MODE_NAMES[mode]);
      title = `Circle of Fifths: ${octWord}-Octave ${q} ${kinds.map((k) => `${cap(k)}s`).join(" and ")}`;
    } else title = `${cap(label(kinds[0], mode, chosen[0]))} ${what}, ${octWord} Octaves`;
    xml = circle(kinds, octs, mode, chosen, title);
  }
  return { title, fileName: `exercises_${slug(title)}.musicxml`, xml, sections };
}
