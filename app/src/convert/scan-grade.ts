/**
 * The PC's check of each PDF before conversion (lento_library/scan_check.py), as Convert PDF shows it: a short badge
 * and the reason, beside the PDFs waiting to be converted and in Review. Pure, so it is tested on its own.
 */
import type { LibraryFile } from "../core/library/model";

export type ScanGrade = "good" | "check" | "poor";

export interface ScanBadge {
  grade: ScanGrade;
  /** The badge's words. */
  label: string;
  /** The line under the row: how likely it is to convert well, and why. */
  note: string;
}

const LABELS: Record<ScanGrade, string> = { good: "Good scan", check: "Check scan", poor: "Poor scan" };

/** The badge for a PDF, or null when the PC hasn't checked it yet (or an older PC doesn't check). */
export function scanBadge(file: LibraryFile | null | undefined): ScanBadge | null {
  const g = file?.scan;
  if (g !== "good" && g !== "check" && g !== "poor") return null;
  const likely = typeof file?.likely === "number" ? Math.max(0, Math.min(100, Math.round(file.likely))) : null;
  const note = file?.scan_note || (likely !== null ? `${likely}% likely to convert well` : "");
  return { grade: g, label: LABELS[g], note };
}

/** Worst first, for sorting a list so the PDFs most likely to need help come to the top. */
export const SCAN_ORDER: Record<string, number> = { poor: 0, check: 1, good: 2 };
