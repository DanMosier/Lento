/**
 * After a split is saved: keeps the new pieces together, as the movements of one work (one Library row that opens to
 * them) or as a collection (a Library setlist). The pieces wait in it as inbox files until the PC files them.
 * Shared by the PDF and MusicXML splitters' hosts (Import › To split, Library).
 */
import { createSetlist, waitingEntry } from "./lists";
import { changeLists } from "./lists-store";
import { createWork } from "./works";
import { changeWorks } from "./works-store";

/** Makes it, and says where to find it. */
export function collectPieces(name: string, paths: string[], asWork: boolean): string {
  if (asWork) {
    changeWorks((w) => createWork(w, name, paths.map(waitingEntry)).works);
    return `Work “${name.trim()}” made: once your PC files the pieces, the Library shows it as one row that opens to its ${paths.length} movements.`;
  }
  changeLists((l) => createSetlist(l, name, paths.map(waitingEntry)).lists);
  return `Collection “${name.trim()}” made: find it in Library › Setlists. Its pieces open from there once they're filed.`;
}
