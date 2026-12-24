/**
 * Saving an Approve or Reject: a small `<score>.review.json` beside the score, which the PC's library index picks
 * up, plus a note on this device until the index shows it. Used by the Review window and by the Review tab's batch
 * buttons, so both save the same thing. Kept small: the Review tab loads it at startup of the Convert screen.
 */
import { reviewedHere } from "../core/library/connection";
import type { DriveLibrary } from "../core/library/library";
import type { LibraryFile, Piece } from "../core/library/model";

export type Verdict = "approved" | "rejected";

/** What happens to a rejected MusicXML (lento_library/rejected.py), said after a Reject. */
export const REJECT_NOTE = 'Your PC moves rejected MusicXML to "Deleted (recoverable)" after an hour; a scanned PDF stays.';

const stem = (name: string) => name.replace(/\.(musicxml|mxl|xml)$/i, "");

/** Writes the verdict for one score. `fixes` and `note` only come from the Review window. */
export async function saveVerdict(
  lib: DriveLibrary,
  piece: Piece,
  xml: LibraryFile,
  verdict: Verdict,
  extra: { note?: string; fixes?: string[] } = {},
): Promise<void> {
  const record: Record<string, unknown> = { status: verdict, at: new Date().toISOString() };
  if (extra.note) record.note = extra.note;
  if (extra.fixes?.length) record.fixes = extra.fixes;
  if (xml.quality) record.quality = xml.quality;
  await lib.writeSidecar(piece.id, `${stem(xml.name)}.review.json`, record);
  const mine = reviewedHere.all();
  mine[xml.name] = verdict;
  reviewedHere.save(mine);
}
