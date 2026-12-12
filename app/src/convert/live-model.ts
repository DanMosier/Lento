/** requests/_live.json and cutting a score to its last bars, for Watch live (live.ts). Pure, so tested on its own. */

export interface LiveState {
  pdf: string;
  page: number;
  pages: number;
  at: string;
  /** Library-relative paths, "" when there is none. */
  image: string;
  bars: string;
}

export function parseLive(raw: unknown): LiveState | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  if (!str(d.pdf)) return null;
  const safe = (p: string) => (p.startsWith("requests/_live/") && !p.includes("..") ? p : "");
  return { pdf: str(d.pdf), page: num(d.page), pages: num(d.pages), at: str(d.at), image: safe(str(d.image)), bars: safe(str(d.bars)) };
}

/** The score cut to its last `bars` measures in every part (enough to see it grow, quick to draw on a phone). */
export function lastBars(xml: string, bars = 8): { xml: string; total: number } {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) return { xml, total: 0 };
  let total = 0;
  for (const part of Array.from(doc.getElementsByTagName("part"))) {
    const measures = Array.from(part.children).filter((c) => c.localName === "measure");
    total = Math.max(total, measures.length);
    const cut = measures.slice(0, Math.max(0, measures.length - bars));
    // the first bar kept needs the clef, key and time of the score: copy the first bar's attributes onto it
    const attrs = measures[0]?.getElementsByTagName("attributes")[0];
    const keep = measures[cut.length];
    if (cut.length && attrs && keep && !keep.getElementsByTagName("attributes").length) keep.insertBefore(attrs.cloneNode(true), keep.firstChild);
    for (const m of cut) m.remove();
  }
  return { xml: total > bars ? new XMLSerializer().serializeToString(doc) : xml, total };
}
