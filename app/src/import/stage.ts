/**
 * Small facts about a PDF's MusicXML, shared by Convert and Settings. Pure functions, so they're tested on their own.
 */
import type { LibraryFile, LibraryIndex } from "../core/library/model";

/** Who made a score's MusicXML, in words (library.json made_by / engine). */
export function sourceLabel(f: LibraryFile): string {
  const engine = f.engine ? ({ homr: "homr", legato: "Legato", audiveris: "Audiveris", flat: "Flat" } as Record<string, string>)[f.engine] ?? f.engine : "";
  switch (f.made_by ?? (f.from === "musescore" ? "musescore" : "")) {
    case "lento":
      return engine ? `Converted by Lento (${engine})` : "Converted by Lento";
    case "flat":
      return "Converted by Flat";
    case "musescore":
      return "Exported from MuseScore";
    case "soundslice":
      return "Read by Soundslice";
    case "added":
      return "Added by hand";
    default:
      return "";
  }
}

const INTERNAL = ["homr", "legato", "audiveris"];

/** MusicXML beside a PDF that Lento's own engines made (library.json made_by / engine): what Start fresh deletes
 * (the same rule as lento_library/reset.py lento_scores). */
export function lentoConverted(index: LibraryIndex | null): number {
  let n = 0;
  for (const p of index?.pieces ?? [])
    for (const f of p.files) if (f.kind === "pdf" && f.musicxml && f.made_by === "lento" && INTERNAL.includes(f.engine ?? "")) n++;
  return n;
}
