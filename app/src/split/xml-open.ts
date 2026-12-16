/**
 * Opens Edit MusicXML (xml-ui.ts) on a library piece's MusicXML: loads it from Drive, saves tempo changes as
 * <score>.fixed for the PC to put in place, saves new pieces in inbox/, and asks the PC to move the original (the
 * MusicXML, then the PDF it was made from) to Originals (pre-split). Used by Library › Edit and Import › To split.
 */
import { collectPieces } from "../core/library/collect";
import { library } from "../core/library/connection";
import type { LibraryFile, Piece } from "../core/library/model";
import { scoreText } from "../core/score";
import { openXmlEditor } from "./xml-ui";

/** The piece's MusicXML of that name, and the PDF it was made from (if any). */
function filesOf(p: Piece, xmlName: string): { xml: LibraryFile; pdf?: LibraryFile } {
  const pdf = p.files.find((f) => f.kind === "pdf" && f.musicxml === xmlName);
  const own = p.files.find((f) => f.kind === "musicxml" && f.name === xmlName);
  return { xml: own ?? { name: xmlName, kind: "musicxml", variant: pdf?.variant ?? "" }, pdf };
}

export async function editMusicXml(p: Piece, xmlName: string, saved?: () => void): Promise<void> {
  const lib = library();
  if (!lib) throw new Error("Connect your library first (Settings).");
  const { xml, pdf } = filesOf(p, xmlName);
  await openXmlEditor({
    name: xmlName,
    title: p.title,
    composer: p.composer,
    load: async () => {
      const got = await lib.open(p, xml, true);
      if (!got.data) throw new Error(`${xmlName} couldn't be downloaded.`);
      return scoreText(xmlName, got.data);
    },
    saveScore: (text) => lib.saveScore(p.id, xmlName, text),
    saveSplit: (folder, files, progress) => lib.saveSplit(folder, files, progress),
    collect: collectPieces,
    moveOriginal: async () => {
      await lib.originalRequest("move", p.id, xmlName);
      if (pdf) await lib.originalRequest("move", p.id, pdf.name);
    },
    saved,
  });
}
